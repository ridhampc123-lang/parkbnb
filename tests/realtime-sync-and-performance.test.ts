import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import { getLocalStore } from '../src/lib/store/marketplace-store';
import { canUserReceiveEvent, realtimeBus, RealtimePortalEvent } from '../src/lib/realtime/event-bus';
import { overstayRepo } from '../src/lib/overstay/overstay-repository';
import { Booking, ParkingSpace, Profile, ProviderProfile } from '../src/types/database';

function createCrossPanelFixture() {
  const store = getLocalStore();
  const suffix = crypto.randomBytes(3).toString('hex');
  const customerId = crypto.randomUUID();
  const otherCustomerId = crypto.randomUUID();
  const ownerId = crypto.randomUUID();
  const adminId = crypto.randomUUID();
  const spaceId = crypto.randomUUID();

  const cust: Profile = {
    id: customerId,
    customer_public_id: `PBN-C-${suffix.toUpperCase()}`,
    full_name: 'Test Driver',
    email: `driver-${suffix}@parkbnb.in`,
    phone_verified: true,
    role: 'customer',
    status: 'active',
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
  const owner: Profile = {
    id: ownerId,
    customer_public_id: `PBN-O-${suffix.toUpperCase()}`,
    full_name: 'Test Owner',
    email: `owner-${suffix}@parkbnb.in`,
    phone_verified: true,
    role: 'provider',
    status: 'active',
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
  const prov: ProviderProfile = {
    id: ownerId,
    owner_public_id: `PBN-O-${suffix.toUpperCase()}`,
    provider_type: 'individual_residential',
    verification_status: 'approved',
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
  store.createProfile(cust, false);
  store.createProfile(owner, false);
  store.saveProviderProfile(prov, false);

  const space: ParkingSpace = {
    id: spaceId,
    space_public_id: `PBN-S-${suffix.toUpperCase()}`,
    property_id: crypto.randomUUID(),
    provider_id: ownerId,
    identifier: `RT-${suffix.toUpperCase()}`,
    title: `Realtime Bay ${suffix}`,
    parking_type: 'covered',
    hourly_rate: 60,
    min_duration_hours: 1,
    max_duration_hours: 24,
    status: 'approved',
    is_active: true,
    availability_status: 'open',
    security_features: ['cctv'],
    has_ev_charging: false,
    vehicle_types: ['car_sedan'],
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
  store.createSpace(space, false);

  const nowMs = Date.now();
  const booking: Booking = {
    id: crypto.randomUUID(),
    booking_reference: `PKB-RT-${suffix.toUpperCase()}`,
    booking_customer_reference: `PBN-REF-${suffix.toUpperCase()}`,
    space_id: spaceId,
    customer_id: customerId,
    provider_id: ownerId,
    vehicle_id: crypto.randomUUID(),
    start_time: new Date(nowMs - 15 * 60_000).toISOString(),
    end_time: new Date(nowMs + 105 * 60_000).toISOString(),
    scheduled_start_at: new Date(nowMs - 15 * 60_000).toISOString(),
    scheduled_end_at: new Date(nowMs + 105 * 60_000).toISOString(),
    status: 'confirmed',
    checkout_status: 'CONFIRMED',
    occupancy_status: 'reserved',
    total_hours: 2,
    base_amount: 120,
    platform_fee: 18,
    tax_amount: 3.24,
    total_amount: 141.24,
    provider_payout_amount: 120,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    space,
  };
  store.createBooking(booking, false);

  return { store, customerId, otherCustomerId, ownerId, adminId, spaceId, booking };
}

describe('ParkBnB Real-Time Multi-Panel Synchronization & Performance System', () => {
  it('1. Emits scoped realtime event immediately when customer or owner updates booking state (Check-In sync)', async () => {
    const { store, customerId, otherCustomerId, ownerId, adminId, booking } = createCrossPanelFixture();
    const customerEvents: RealtimePortalEvent[] = [];
    const ownerEvents: RealtimePortalEvent[] = [];
    const adminEvents: RealtimePortalEvent[] = [];
    const strangerEvents: RealtimePortalEvent[] = [];

    const unsub = realtimeBus.subscribe((evt) => {
      if (canUserReceiveEvent(evt, customerId, 'customer')) customerEvents.push(evt);
      if (canUserReceiveEvent(evt, ownerId, 'provider')) ownerEvents.push(evt);
      if (canUserReceiveEvent(evt, adminId, 'admin')) adminEvents.push(evt);
      if (canUserReceiveEvent(evt, otherCustomerId, 'customer')) strangerEvents.push(evt);
    });

    const prevSnapshot = { ...booking };
    const checkInRes = store.customerCheckInBooking(booking.id, customerId);
    assert.equal(checkInRes.success, true);

    await overstayRepo.updateBookingOverstayState(
      booking.id,
      {
        status: 'active',
        checkout_status: 'CHECKED_IN',
        occupancy_status: 'occupied',
        gate_status: 'checked_in',
        check_in_at: new Date().toISOString(),
      },
      {
        previousBooking: prevSnapshot,
        actorId: customerId,
        actorRole: 'customer',
        reason: 'Customer checked in at gate',
      }
    );

    unsub();

    const custMatch = customerEvents.find((e) => e.bookingId === booking.id && e.action === 'CHECKED_IN');
    const ownerMatch = ownerEvents.find((e) => e.bookingId === booking.id && e.action === 'CHECKED_IN');
    const adminMatch = adminEvents.find((e) => e.bookingId === booking.id && e.action === 'CHECKED_IN');
    const strangerMatch = strangerEvents.find((e) => e.bookingId === booking.id);

    assert.ok(custMatch, 'Customer panel must receive instant check-in update');
    assert.ok(ownerMatch, 'Owner panel must receive instant check-in update to replace stale Check In button');
    assert.ok(adminMatch, 'Admin console must receive live booking update without manual refresh');
    assert.equal(strangerMatch, undefined, 'Other customers must NEVER receive private booking events');

    const latest = store.getBookingById(booking.id);
    assert.equal(latest?.status, 'active');
    assert.equal(latest?.checkout_status, 'CHECKED_IN');
    assert.equal(latest?.occupancy_status, 'occupied');
  });

  it('2. Supports revision cursor delta sync (getEventsSince) with strict role isolation', () => {
    const startRev = realtimeBus.getRevision();
    const customerId = crypto.randomUUID();
    const ownerId = crypto.randomUUID();
    const otherUserId = crypto.randomUUID();
    const adminId = crypto.randomUUID();
    const bookingId = crypto.randomUUID();

    realtimeBus.emit({
      domain: 'booking',
      action: 'owner_remote_vacant',
      bookingId,
      customerId,
      providerId: ownerId,
    });

    const customerDelta = realtimeBus.getEventsSince(startRev, customerId, 'customer');
    const ownerDelta = realtimeBus.getEventsSince(startRev, ownerId, 'provider');
    const adminDelta = realtimeBus.getEventsSince(startRev, adminId, 'admin');
    const otherDelta = realtimeBus.getEventsSince(startRev, otherUserId, 'customer');

    assert.equal(customerDelta.some((e) => e.bookingId === bookingId), true);
    assert.equal(ownerDelta.some((e) => e.bookingId === bookingId), true);
    assert.equal(adminDelta.some((e) => e.bookingId === bookingId), true);
    assert.equal(otherDelta.some((e) => e.bookingId === bookingId), false);
    assert.equal(realtimeBus.getEventsSince(realtimeBus.getRevision(), customerId, 'customer').length, 0);
  });

  it('3. Preserves read-cache hydration without forcing blocking disk rewrites on persist=false', () => {
    const store = getLocalStore();
    const id = crypto.randomUUID();
    const profile: Profile = {
      id,
      customer_public_id: `PBN-C-${id.slice(0, 6).toUpperCase()}`,
      full_name: 'Fast Cache User',
      email: `fast-${id.slice(0, 6)}@parkbnb.in`,
      phone_verified: false,
      role: 'customer',
      status: 'active',
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    const start = performance.now();
    store.createProfile(profile, false);
    const elapsedMs = performance.now() - start;

    assert.ok(store.getProfileById(id));
    assert.ok(elapsedMs < 50, `Expected non-blocking in-memory hydration (<50ms), got ${elapsedMs}ms`);
  });
});
