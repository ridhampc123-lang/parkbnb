import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'crypto';
import {
  filterConfirmedBookings,
  isBookingPassVisible,
  isBookingPaymentConfirmed,
} from '../src/lib/booking/payment-visibility';
import { evaluateSpaceAvailability } from '../src/lib/availability/availability-engine';
import { getLocalStore } from '../src/lib/store/marketplace-store';
import { Booking, BookingHold, ParkingSpace } from '../src/types/database';

const ROOT = path.resolve(process.cwd());
const readSrc = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function makeSpace(overrides?: Partial<ParkingSpace>): ParkingSpace {
  return {
    id: `spc-${crypto.randomUUID().slice(0, 8)}`,
    property_id: 'prop-vis-1',
    provider_id: 'host-vis-1',
    identifier: 'A-10',
    title: 'Test Basement Bay',
    parking_type: 'covered',
    hourly_rate: 60,
    status: 'approved',
    is_active: true,
    availability_status: 'open',
    availability_schedule_mode: 'every_day',
    availability_timezone: 'Asia/Kolkata',
    total_capacity: 1,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    ...overrides,
  };
}

function makeBooking(overrides?: Partial<Booking>): Booking {
  const nowIso = new Date().toISOString();
  return {
    id: `bk-${crypto.randomUUID().slice(0, 8)}`,
    booking_reference: 'PKB-TEST-1001',
    space_id: 'spc-vis-1',
    customer_id: 'cust-vis-1',
    provider_id: 'host-vis-1',
    vehicle_id: 'veh-vis-1',
    start_time: new Date(Date.now() + 3600_000).toISOString(),
    end_time: new Date(Date.now() + 7200_000).toISOString(),
    status: 'hold_pending',
    booking_state: 'pending_payment',
    payment_status: 'pending',
    checkout_status: 'PENDING',
    captured_amount: 0,
    total_hours: 1,
    base_amount: 60,
    platform_fee: 9,
    tax_amount: 1.62,
    total_amount: 70.62,
    provider_payout_amount: 60,
    created_at: nowIso,
    updated_at: nowIso,
    ...overrides,
  };
}

describe('Navbar Optimization, Payment Visibility Gate & 10-Min Lock Model', () => {
  it('1. HostNavbar removes Verified Host badge and prevents wrapping/clipping', () => {
    const hostNavbar = readSrc('src/components/layout/host-navbar.tsx');
    assert.equal(
      hostNavbar.includes('Verified Host'),
      false,
      'Verified Host badge must be removed from HostNavbar'
    );
    assert.ok(hostNavbar.includes('whitespace-nowrap'), 'HostNavbar items must prevent 2-line wrapping');
    assert.ok(hostNavbar.includes('shrink-0'), 'HostNavbar items must not shrink/clip off right edge');
    assert.ok(hostNavbar.includes('More'), 'Secondary nav links should be grouped cleanly in More dropdown');
  });

  it('2. isBookingPaymentConfirmed blocks hold_pending, payment_failed, and unpaid expired/cancelled bookings', () => {
    const holdPending = makeBooking({ status: 'hold_pending', payment_status: 'pending' });
    const paymentFailed = makeBooking({ status: 'payment_failed', payment_status: 'failed' });
    const unpaidExpired = makeBooking({
      status: 'expired',
      payment_status: 'pending',
      checkout_status: 'PENDING',
      captured_amount: 0,
    });
    const unpaidCancelled = makeBooking({
      status: 'cancelled_by_customer',
      payment_status: 'pending',
      checkout_status: 'PENDING',
      captured_amount: 0,
    });

    assert.equal(isBookingPaymentConfirmed(holdPending), false);
    assert.equal(isBookingPassVisible(holdPending), false);
    assert.equal(isBookingPaymentConfirmed(paymentFailed), false);
    assert.equal(isBookingPaymentConfirmed(unpaidExpired), false);
    assert.equal(isBookingPaymentConfirmed(unpaidCancelled), false);

    const confirmed = makeBooking({
      status: 'confirmed',
      booking_state: 'confirmed',
      payment_status: 'captured',
      checkout_status: 'CONFIRMED',
      captured_amount: 70.62,
    });
    const active = makeBooking({
      status: 'active',
      booking_state: 'confirmed',
      payment_status: 'captured',
      checkout_status: 'CHECKED_IN',
      captured_amount: 70.62,
    });
    const refundedAfterPayment = makeBooking({
      status: 'cancelled_by_admin',
      booking_state: 'cancelled',
      payment_status: 'refunded',
      checkout_status: 'CANCELLED',
      captured_amount: 70.62,
    });

    assert.equal(isBookingPaymentConfirmed(confirmed), true);
    assert.equal(isBookingPassVisible(confirmed), true);
    assert.equal(isBookingPaymentConfirmed(active), true);
    assert.equal(isBookingPaymentConfirmed(refundedAfterPayment), true);

    const filtered = filterConfirmedBookings([
      holdPending,
      paymentFailed,
      unpaidExpired,
      unpaidCancelled,
      confirmed,
      active,
    ]);
    assert.equal(filtered.length, 2);
  });

  it('3. 10-minute lock stays safe for other drivers during checkout, and releases immediately on expiry/cancel', () => {
    const space = makeSpace();
    const startTime = new Date(Date.now() + 2 * 3600_000).toISOString();
    const endTime = new Date(Date.now() + 4 * 3600_000).toISOString();

    const activeHold: BookingHold = {
      id: 'hold-active-1',
      space_id: space.id,
      customer_id: 'cust-A',
      start_time: startTime,
      end_time: endTime,
      expires_at: new Date(Date.now() + 10 * 60_000).toISOString(),
      is_active: true,
      status: 'active',
      created_at: new Date().toISOString(),
    };
    const holdPendingBooking = makeBooking({
      space_id: space.id,
      customer_id: 'cust-A',
      hold_id: activeHold.id,
      start_time: startTime,
      end_time: endTime,
      status: 'hold_pending',
    });

    // Customer B cannot steal the slot during the 10-min hold
    const blockedForB = evaluateSpaceAvailability({
      space,
      startTime,
      endTime,
      excludingCustomerId: 'cust-B',
      bookings: [holdPendingBooking],
      holds: [activeHold],
    });
    assert.equal(blockedForB.available, false);
    assert.equal(blockedForB.reasonCode, 'ACTIVE_HOLD_CONFLICT');

    // Customer A (owner of the hold) is NOT blocked by their own hold
    const allowedForA = evaluateSpaceAvailability({
      space,
      startTime,
      endTime,
      excludingCustomerId: 'cust-A',
      bookings: [holdPendingBooking],
      holds: [activeHold],
    });
    assert.equal(allowedForA.available, true);

    // Once the linked hold is released/expired, Customer B can book immediately even before cron runs
    const releasedHold: BookingHold = {
      ...activeHold,
      is_active: false,
      status: 'released',
    };
    const freeAfterRelease = evaluateSpaceAvailability({
      space,
      startTime,
      endTime,
      excludingCustomerId: 'cust-B',
      bookings: [holdPendingBooking],
      holds: [releasedHold],
    });
    assert.equal(freeAfterRelease.available, true);
  });

  it('4. Customer, Host, and Admin panels and Admin metrics exclude unconfirmed bookings', () => {
    const store = getLocalStore();
    const beforeMetrics = store.getAdminMetrics();

    const unpaid = makeBooking({
      id: `bk-unpaid-${crypto.randomUUID().slice(0, 6)}`,
      status: 'hold_pending',
      payment_status: 'pending',
    });
    store.createBooking(unpaid, false);

    const afterUnpaidMetrics = store.getAdminMetrics();
    assert.equal(
      afterUnpaidMetrics.totalBookings,
      beforeMetrics.totalBookings,
      'Unpaid hold_pending booking must not increment Admin totalBookings'
    );

    // Verify all panel files use payment visibility guards
    const guardedFiles = [
      'src/app/(customer)/account/page.tsx',
      'src/app/(customer)/account/bookings/page.tsx',
      'src/app/(customer)/account/bookings/bookings-client.tsx',
      'src/app/(customer)/account/bookings/[id]/booking-detail-client.tsx',
      'src/app/(customer)/account/payments/page.tsx',
      'src/app/(provider)/host/page.tsx',
      'src/app/(provider)/host/bookings/page.tsx',
      'src/app/(provider)/host/bookings/host-bookings-client.tsx',
      'src/app/(provider)/host/calendar/page.tsx',
      'src/app/(provider)/host/earnings/page.tsx',
      'src/app/(admin)/admin/bookings/page.tsx',
      'src/app/(admin)/admin/bookings/bookings-client.tsx',
      'src/app/api/realtime/booking/[id]/route.ts',
    ];
    for (const rel of guardedFiles) {
      const src = readSrc(rel);
      assert.ok(
        src.includes('isBookingPaymentConfirmed') ||
          src.includes('filterConfirmedBookings') ||
          src.includes('isBookingPassVisible'),
        `${rel} must enforce payment confirmation visibility guard`
      );
    }
  });
});
