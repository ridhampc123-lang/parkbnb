import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import { getLocalStore } from '@/lib/store/marketplace-store';
import { repository } from '@/lib/db/supabase-repository';
import { overstayRepo } from '@/lib/overstay/overstay-repository';
import { availabilityRepo } from '@/lib/availability/availability-repository';
import { evaluateCheckInWindow } from '@/lib/booking/check-in-window';
import {
  dispatchPreArrivalEmailForBooking,
  reconcileBookingsLifecycle,
} from '@/lib/booking/pre-arrival-reminder';
import type { CustomEmailTransportFn } from '@/lib/email/booking-email';
import type { Booking, ParkingSpace, Profile, ProviderProfile } from '@/types/database';

function createCheckInLifecycleFixture() {
  const store = getLocalStore();
  const suffix = crypto.randomBytes(4).toString('hex');
  const customerId = `cust-win-${suffix}`;
  const otherCustomerId = `cust-next-${suffix}`;
  const ownerId = `owner-win-${suffix}`;
  const spaceId = `spc-win-${suffix}`;
  const propertyId = `prop-win-${suffix}`;

  const customerProfile: Profile = {
    id: customerId,
    customer_public_id: `PBN-C-${suffix.toUpperCase()}`,
    full_name: 'Aarav Patel',
    email: `aarav.${suffix}@parkbnb.in`,
    phone: '+919876543210',
    phone_verified: true,
    role: 'customer',
    status: 'active',
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
  store.createProfile(customerProfile);

  const ownerProfile: Profile = {
    id: ownerId,
    full_name: 'Host Mehta',
    email: `host.${suffix}@parkbnb.in`,
    phone_verified: true,
    role: 'provider',
    status: 'active',
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
  store.createProfile(ownerProfile);

  const providerProfile: ProviderProfile = {
    id: ownerId,
    owner_public_id: `PBN-O-${suffix.toUpperCase()}`,
    provider_type: 'individual_residential',
    verification_status: 'approved',
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
  store.saveProviderProfile(providerProfile);

  const space: ParkingSpace = {
    id: spaceId,
    space_public_id: `PBN-S-${suffix.toUpperCase()}`,
    owner_public_id: providerProfile.owner_public_id,
    property_id: propertyId,
    provider_id: ownerId,
    identifier: 'G-04',
    title: `Window Control Bay ${suffix}`,
    parking_type: 'covered',
    hourly_rate: 60,
    min_duration_hours: 1,
    max_duration_hours: 24,
    total_capacity: 1,
    security_features: ['cctv'],
    has_ev_charging: false,
    vehicle_types: ['car_sedan'],
    status: 'approved',
    is_active: true,
    availability_status: 'open',
    availability_schedule_mode: 'every_day',
    availability_timezone: 'Asia/Kolkata',
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    property: {
      id: propertyId,
      provider_id: ownerId,
      title: 'Navrangpura Plaza',
      property_type: 'commercial',
      address_line1: 'CG Road',
      area: 'Navrangpura',
      city: 'Ahmedabad',
      postal_code: '380009',
      latitude: 23.035,
      longitude: 72.56,
      created_at: new Date().toISOString(),
    },
  };
  store.createSpace(space);

  const createBooking = (
    startMs: number,
    endMs: number,
    overrides: Partial<Booking> = {}
  ): Booking => {
    const id = overrides.id || crypto.randomUUID();
    const booking: Booking = {
      id,
      booking_reference: `PKB-WIN-${crypto.randomBytes(2).toString('hex').toUpperCase()}`,
      booking_customer_reference: `PBN-REF-${suffix.toUpperCase()}`,
      customer_id: customerId,
      provider_id: ownerId,
      space_id: spaceId,
      vehicle_id: `veh-${suffix}`,
      start_time: new Date(startMs).toISOString(),
      end_time: new Date(endMs).toISOString(),
      scheduled_start_at: new Date(startMs).toISOString(),
      scheduled_end_at: new Date(endMs).toISOString(),
      status: 'confirmed',
      booking_state: 'confirmed',
      checkout_status: 'CONFIRMED',
      occupancy_status: 'reserved',
      total_hours: 2,
      base_amount: 120,
      platform_fee: 18,
      tax_amount: 3.24,
      total_amount: 141.24,
      provider_payout_amount: 120,
      created_at: new Date(startMs - 4 * 3600_000).toISOString(),
      updated_at: new Date().toISOString(),
      space,
      customer: customerProfile,
      ...overrides,
    };
    return store.createBooking(booking);
  };

  return {
    store,
    customerId,
    otherCustomerId,
    ownerId,
    spaceId,
    customerProfile,
    space,
    createBooking,
  };
}

describe('Booking Check-In Window, Auto-Expiry & 15-Minute Pre-Arrival Email', () => {
  it('1. Rejects check-in before start_time and allows check-in strictly inside [start_time, end_time)', () => {
    const fx = createCheckInLifecycleFixture();
    const now = Date.now();

    // Future booking: starts in 2 hours
    const futureBk = fx.createBooking(now + 2 * 3600_000, now + 4 * 3600_000);
    const preWindowEval = evaluateCheckInWindow(futureBk, now);
    assert.equal(preWindowEval.allowed, false);
    assert.equal(preWindowEval.reason, 'not_yet_open');

    const earlyCustRes = fx.store.customerCheckInBooking(futureBk.id, fx.customerId);
    assert.equal(earlyCustRes.success, false);
    assert.match(earlyCustRes.error || '', /Check-in opens at/i);

    const earlyHostRes = fx.store.hostCheckInBooking(futureBk.id, fx.ownerId);
    assert.equal(earlyHostRes.success, false);
    assert.match(earlyHostRes.error || '', /Check-in opens at/i);

    // Booking within active window: started 10m ago, ends in 50m
    const activeWindowBk = fx.createBooking(now - 10 * 60_000, now + 50 * 60_000);
    const inWindowEval = evaluateCheckInWindow(activeWindowBk, now);
    assert.equal(inWindowEval.allowed, true);
    assert.equal(inWindowEval.reason, 'allowed');

    const custCheckIn = fx.store.customerCheckInBooking(activeWindowBk.id, fx.customerId);
    assert.equal(custCheckIn.success, true);
    assert.equal(custCheckIn.booking?.status, 'active');
    assert.ok(custCheckIn.booking?.check_in_at);
  });

  it('2. Blocks check-in after end_time and auto-expires unchecked-in booking regardless of arrival', () => {
    const fx = createCheckInLifecycleFixture();
    const now = Date.now();
    // Ended 30 minutes ago and never checked in
    const missedBk = fx.createBooking(now - 150 * 60_000, now - 30 * 60_000);

    const postWindowEval = evaluateCheckInWindow(missedBk, now);
    assert.equal(postWindowEval.allowed, false);
    assert.equal(postWindowEval.reason, 'expired');

    const lateCustRes = fx.store.customerCheckInBooking(missedBk.id, fx.customerId);
    assert.equal(lateCustRes.success, false);
    assert.match(lateCustRes.error || '', /expired/i);

    const updatedAfterAttempt = fx.store.getBookingById(missedBk.id);
    assert.equal(updatedAfterAttempt?.status, 'expired');
    assert.equal(updatedAfterAttempt?.occupancy_status, 'vacant_confirmed');

    // Host also cannot check in the expired reservation afterwards
    const lateHostRes = fx.store.hostCheckInBooking(missedBk.id, fx.ownerId);
    assert.equal(lateHostRes.success, false);
    assert.match(lateHostRes.error || '', /expired/i);
  });

  it('3. Automatically expires unchecked-in bookings on reconciliation & frees space for future bookings', async () => {
    const fx = createCheckInLifecycleFixture();
    const now = Date.now();
    const endMs = now - 60_000; // Ended 1 minute ago
    const startMs = endMs - 120 * 60_000;
    const missedBk = fx.createBooking(startMs, endMs);

    const stats = await overstayRepo.runCheckoutAndOverstayReconciliation(now);
    assert.ok(stats.expiredNoShows >= 1);

    const persisted = await repository.getBookingById(missedBk.id);
    assert.equal(persisted?.status, 'expired');
    assert.equal(persisted?.booking_state, 'cancelled');
    assert.equal(persisted?.checkout_status, 'CANCELLED');
    assert.equal(persisted?.occupancy_status, 'vacant_confirmed');
    assert.equal(persisted?.check_in_at, undefined);

    // Space is immediately available for another driver
    const nextEval = await availabilityRepo.evaluateSpace(
      fx.spaceId,
      new Date(now + 10 * 60_000).toISOString(),
      new Date(now + 70 * 60_000).toISOString(),
      { excludingCustomerId: fx.otherCustomerId }
    );
    assert.equal(nextEval.available, true);

    // Customer attempt after expiry fails permanently
    const retryRes = fx.store.customerCheckInBooking(missedBk.id, fx.customerId);
    assert.equal(retryRes.success, false);
  });

  it('4. Sends 15-minute pre-arrival email reminder idempotently before start_time and skips instant at-gate bookings', async () => {
    const fx = createCheckInLifecycleFixture();
    const baseNow = Date.now();
    const startMs = baseNow + 60 * 60_000; // starts in 60 minutes
    const endMs = startMs + 120 * 60_000;
    const scheduledBk = fx.createBooking(startMs, endMs);

    const sentEmails: Array<{ recipientEmail: string; subject: string; text: string }> = [];
    const mockTransport: CustomEmailTransportFn = async (payload) => {
      sentEmails.push({
        recipientEmail: payload.recipientEmail,
        subject: payload.subject,
        text: payload.text,
      });
      return {
        sent: true,
        provider: 'brevo',
        recipient: payload.recipientEmail,
        messageId: 'mock-msg-15m',
      };
    };

    // A. 30 minutes before start -> MUST NOT send yet
    const tooEarly = await dispatchPreArrivalEmailForBooking(
      scheduledBk,
      startMs - 30 * 60_000,
      mockTransport
    );
    assert.equal(tooEarly.attempted, false);
    assert.equal(sentEmails.length, 0);

    // B. Exactly 15 minutes before start -> MUST send email with arrival window & expiry warning
    const rightOnTime = await dispatchPreArrivalEmailForBooking(
      scheduledBk,
      startMs - 15 * 60_000,
      mockTransport
    );
    assert.equal(rightOnTime.attempted, true);
    assert.equal(rightOnTime.emailResult?.sent, true);
    assert.equal(sentEmails.length, 1);
    assert.equal(sentEmails[0].recipientEmail, fx.customerProfile.email);
    assert.match(sentEmails[0].subject, /15 Minutes/i);
    assert.match(sentEmails[0].text, /expire automatically/i);

    // C. Repeat sweeps 10 minutes & 5 minutes before start -> strictly idempotent (zero duplicate emails)
    await dispatchPreArrivalEmailForBooking(scheduledBk, startMs - 10 * 60_000, mockTransport);
    await reconcileBookingsLifecycle([scheduledBk], startMs - 5 * 60_000, mockTransport);
    assert.equal(sentEmails.length, 1);

    // D. Instant Quick Book starting immediately at creation time skips duplicate 15m pre-arrival email
    const instantBk = fx.createBooking(baseNow, baseNow + 60 * 60_000, {
      source: 'quick_book',
      booking_type: 'instant',
      created_at: new Date(baseNow).toISOString(),
    });
    const instantRes = await dispatchPreArrivalEmailForBooking(
      instantBk,
      baseNow,
      mockTransport
    );
    assert.equal(instantRes.attempted, false);
    assert.equal(sentEmails.length, 1);
  });
});
