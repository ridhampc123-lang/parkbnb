# PARKBNB — LATE CHECKOUT, OVERSTAY MANAGEMENT & AUTOMATED PARKING AVAILABILITY AUDIT REPORT

## 1. Existing Architecture
- **Framework**: Next.js 15 App Router with Server Actions, API Route Handlers (`src/app/api/*`), and PostgreSQL/Supabase (`@supabase/supabase-js`, `@supabase/ssr`).
- **Central Availability Engine**:
  - `src/lib/availability/availability-engine.ts` (`evaluateSpaceAvailability`, `isCoveredByWeeklyWindows`)
  - `src/lib/availability/availability-repository.ts` (`availabilityRepo`, `withSpaceConcurrencyLock`)
  - `src/lib/availability/timezone.ts` (`localDateTimeToUtcIso`, `DEFAULT_PARKING_TIMEZONE = 'Asia/Kolkata'`)
- **Repository & Store Layer**:
  - `src/lib/db/supabase-repository.ts` (`repository`) persists to Supabase PostgreSQL with graceful fallback & synchronization to `src/lib/store/marketplace-store.ts` (`getLocalStore()`).
- **Portals**:
  - Customer Portal (`src/app/(customer)/account/bookings/*`, `src/app/(customer)/account/notifications/*`)
  - Owner/Host Portal (`src/app/(provider)/host/bookings/*`, `src/app/(provider)/host/calendar/*`, `src/app/(provider)/host/spaces/*`)
  - Admin Console (`src/app/(admin)/admin/bookings/*`, `src/app/(admin)/admin/disputes/*`, `src/app/(admin)/admin/listings/*`)

---

## 2. Relevant Database Tables & Enums
From `supabase/migrations/20261121000001_initial_schema.sql` & `20261201000001_availability_system.sql`:
- `booking_status` ENUM: `'hold_pending' | 'confirmed' | 'active' | 'completed' | 'cancelled_by_customer' | 'cancelled_by_provider' | 'cancelled_by_admin' | 'expired' | 'payment_failed' | 'disputed'`
- `bookings`: stores `id`, `booking_reference`, `space_id`, `customer_id`, `provider_id`, `vehicle_id`, `start_time`, `end_time`, `booking_duration_range` (`tstzrange`), `status`, pricing fields (`base_amount`, `platform_fee`, `tax_amount`, `total_amount`, `provider_payout_amount`), `check_in_at`, `check_out_at`. Exclusion constraint `no_overlapping_confirmed_bookings` enforces zero overlap for `status IN ('confirmed', 'active')`.
- `booking_holds`: 10-minute checkout reservation holds with `hold_duration_range` (`tstzrange`), `expires_at`, `is_active`.
- `payment_orders`, `payment_transactions`, `payment_webhook_events`, `financial_ledger_entries`.
- `provider_profiles` & `parking_spaces`: host verification, payout settings, open/closed availability, weekly rules (`availability_rules`), manual blocks (`provider_blocks`), and `availability_audit_logs`.

---

## 3. Existing Booking Lifecycle
1. `initiateBookingHoldAction` (`src/server/actions/booking-actions.ts`): validates city, listing open status, weekly schedule, blocks, bookings, and holds via `availabilityRepo.evaluateSpace` + `repository.createHold` (`withSpaceConcurrencyLock`), creates booking in `hold_pending`.
2. `confirmBookingPaymentAction` & Razorpay webhook (`src/app/api/webhooks/razorpay/route.ts`): verifies HMAC-SHA256 signature, re-validates availability, transitions booking to `confirmed`, records double-entry ledger entries, releases hold.
3. Gate check-in/check-out:
   - `hostCheckInBooking` / `customerCheckInBooking`: transitions `confirmed` -> `active` (sets `check_in_at`).
   - `hostCheckOutBooking` / `customerCheckOutBooking`: transitions `active` -> `completed` (sets `check_out_at`, calculates `overstay_minutes`/`overstay_amount` only at checkout time if `now > end_time`).
   - `extendBookingAction`: directly mutates `end_time` in `localStore` **without checking conflicts, owner schedule, or collecting payment, and does not persist to PostgreSQL**.

---

## 4. Existing Notification & Payment Implementation
- **Notifications**:
  - `InAppNotification` exists in `marketplace-store.ts` (`getNotificationsByUser`, `notifications` Map), NOT backed by a persistent PostgreSQL notification events table.
  - `src/app/(customer)/account/notifications/notifications-client.tsx` currently synthesizes alert strings dynamically from `bookings` rows (`confirmed`, `active`, `completed`, `cancelled`) — no checkout reminders, grace-period alerts, overstay notices, or owner alerts.
  - `sendNotificationEmail` / real email delivery channel integration does not yet log per-event delivery status (`pending | sent | failed | retried`).
- **Payments & Cron**:
  - `src/app/api/webhooks/razorpay/route.ts` handles `payment.captured` and `payment.failed` for initial bookings, using `payment_webhook_events` schema in SQL, but lacks extension payment verification/webhook handling and idempotency keys for extensions.
  - `vercel.json` defines `/api/cron/cleanup` running only `0 0 * * *` (once daily!) and only calling `cleanupExpiredHoldsAndOtps()`. There is no frequent scheduled worker for 10-minute pre-checkout reminders, checkout-time notices, 10-minute grace period expiry, overdue detection, or notification retries.

---

## 5. Missing Functionality Identified
1. **No Checkout Deadline State Machine**: No `checkout_status` / `occupancy_status` tracking distinguishing booking completion from physical vehicle departure (`scheduled_start_at`, `scheduled_end_at`, `departure_declared_at`, `departure_confirmed_at`, `grace_period_ends_at`, `overstay_started_at`, etc.).
2. **Unsafe `extendBookingAction`**: Currently extends `end_time` only in memory without checking next confirmed bookings, active holds, owner weekly schedule, owner overstay policy, payment verification, or PostgreSQL persistence.
3. **No Customer Checkout Response Actions**: Missing `I'M LEAVING` (10 min before), `EXTEND PARKING`, `I'VE LEFT` (departure declaration), and payment-backed `REQUEST EXTENSION` (+15m, +30m, +1h, +2h, custom).
4. **No Owner Remote Occupancy Controls**: `hostReportOverstayAction` only writes an audit log string without updating booking overstay state, keeping availability blocked, notifying the customer, or enabling remote `VEHICLE HAS LEFT` / `VEHICLE STILL PARKED` / `CONTACT CUSTOMER` / `REPORT A PROBLEM` workflows.
5. **Availability Engine Gap on Unconfirmed Occupancy & Overstay**:
   - `evaluateSpaceAvailability` currently checks `bookings` only up to `[b.start_time, b.end_time]` for `status IN ('confirmed', 'active')`. If a booking reaches `end_time` while `occupancy_status` is still `occupied | unconfirmed | overstay`, any booking window AFTER `b.end_time` would appear falsely available to new customers unless protected!
   - PostgreSQL `no_overlapping_confirmed_bookings` and `check_space_availability` must also block conflicting reservations when `occupancy_status IN ('occupied', 'departure_unconfirmed', 'overstay_confirmed')` or `checkout_status IN ('OVERDUE_UNCONFIRMED', 'OVERSTAY_CONFIRMED', 'DEPARTURE_DECLARED')` unless explicitly overridden by confirmed physical vacancy or explicit opt-in owner policy.
6. **No Owner Configurable Overstay Policy**: Missing grace period duration, overstay fee multiplier/rate, allow-extension toggle, immediate alert toggle, and explicit opt-in policy choice (`block_until_vacancy_confirmed` default vs risk-acknowledged opt-in).
7. **Admin Overstay & Dispute Intervention**: Missing dedicated Overdue/Unconfirmed/Overstay queue, complete booking lifecycle timeline, payment/extension audit view, and audited manual status/dispute resolution.

---

## 6. Root Causes of Existing Problems
1. `bookings.status` previously overloaded reservation payment state with physical gate presence (`confirmed` -> `active` -> `completed`), leaving no clean representation for `OVERDUE_UNCONFIRMED`, `DEPARTURE_DECLARED`, `OVERSTAY_CONFIRMED`, or `EXTENSION_PAYMENT_PENDING`.
2. `extendBookingAction` bypassed `availabilityRepo`, `withSpaceConcurrencyLock`, payment verification, and Supabase persistence.
3. Availability calculations only evaluated `[start_time, end_time]` bounds instead of checking whether physical occupancy is still unresolved or overstaying beyond `end_time`.
4. No persistent `booking_checkout_events`, `booking_extensions`, `booking_status_history`, `notification_events`, `occupancy_confirmations`, or scheduled reconciliation engine existed.

---

## 7. Implementation Plan
1. **Migration (`supabase/migrations/20261202000001_overstay_and_checkout.sql`)**:
   - Extend `bookings` cleanly with `checkout_status`, `occupancy_status`, `scheduled_start_at`, `scheduled_end_at`, `departure_declared_at`, `departure_confirmed_at`, `departure_confirmed_by`, `extension_requested_at`, `extension_approved_at`, `grace_period_ends_at`, `overstay_started_at`, `checkout_reminder_sent_at`, `customer_response_status`, `customer_response_at`.
   - Extend `provider_profiles` with configurable owner overstay policy (`overstay_grace_minutes`, `overstay_hourly_multiplier`, `allow_extensions`, `immediate_overstay_alerts`, `allow_new_booking_on_unconfirmed_departure`, `overstay_policy_acknowledged_at`).
   - Add tables with full RLS: `booking_extensions`, `booking_checkout_events`, `booking_status_history`, `notification_events`, `occupancy_confirmations` (plus `idempotency_key` unique constraints and `no_overlapping_confirmed_bookings` protection).
   - Upgrade `check_space_availability` RPC so unconfirmed departures / active overstays block future bookings past `end_time` up to resolution.
2. **Backend Engine (`src/lib/overstay/overstay-engine.ts` & `src/lib/overstay/overstay-repository.ts`)**:
   - Pure state transition & pricing helpers (`computeCheckoutLifecycleState`, `calculateExtensionQuote`, `calculateOverstayFee`, timezone formatting in `Asia/Kolkata`).
   - Authoritative idempotent background reconciliation worker (`runCheckoutAndOverstayReconciliation`) processing: 10-min pre-checkout reminders -> checkout-time notifications -> 10-min grace period -> `OVERDUE_UNCONFIRMED` + owner alert -> pending hold cleanup -> failed notification retries.
   - Safe customer extension quote + payment verification + transactional application (`requestExtensionQuote`, `initiateExtensionPayment`, `confirmExtensionPayment`).
   - Customer departure responses (`I'M LEAVING`, `I'VE LEFT`) & Owner remote occupancy actions (`VEHICLE HAS LEFT`, `VEHICLE STILL PARKED`, `CONTACT CUSTOMER`, `REPORT A PROBLEM`) + configurable policy enforcement.
3. **Availability Engine Upgrade (`src/lib/availability/availability-engine.ts` & `availability-repository.ts`)**:
   - Distinguish scheduled time vs physical occupancy! Active, `OVERDUE_UNCONFIRMED`, `OVERSTAY_CONFIRMED`, `CHECKOUT_EXPECTED`, and unresolved `DEPARTURE_DECLARED` (when default strict vacancy policy applies) protect future booking intervals from conflicting customers until vacancy is confirmed or policy overrides.
4. **APIs, Webhooks & Cron**:
   - `/api/cron/checkout-monitor` (and update `/api/cron/cleanup` + `vercel.json` schedule) with idempotency lock & error logging.
   - Extend `/api/webhooks/razorpay` cleanly for extension payments (`notes.payment_purpose === 'booking_extension'`), duplicate webhook idempotency via `payment_webhook_events`, and failed extension handling.
5. **UI Upgrades**:
   - Customer active booking detail (`booking-detail-client.tsx`) + notifications center (`notifications-client.tsx`): live countdown, scheduled deadline, action buttons (`I'M LEAVING`, `I'VE LEFT`, `EXTEND PARKING` with +15m/+30m/+1h/+2h/custom options & live quote/payment), explicit overdue warnings.
   - Owner Dashboard (`host/bookings` + dedicated **Checkout & Overstay Management** view + overstay policy controls in `host/settings`): Active, Upcoming Checkout (<30m), Overdue/Overstay tabs, customer response & extension status, and one-tap `Vehicle Has Left`, `Vehicle Still Parked`, `Contact Customer`, `Report Problem`, `Escalate to Admin`.
   - Admin Management (`admin/bookings` + `admin/disputes`): Upcoming checkouts, overdue/unconfirmed departures, confirmed overstays, extension & failed payment events, notification errors, full timeline & audited manual intervention.
6. **Automated Tests**: `tests/late-checkout-and-overstay.test.ts` covering all 22 scenarios + full `npm test`, `npx tsc --noEmit`, `npm run build`.
