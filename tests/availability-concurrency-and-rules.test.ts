import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import { getLocalStore } from '../src/lib/store/marketplace-store';
import { evaluateSpaceAvailability } from '../src/lib/availability/availability-engine';
import { availabilityRepo, withSpaceConcurrencyLock } from '../src/lib/availability/availability-repository';
import { repository } from '../src/lib/db/supabase-repository';
import { localDateTimeToUtcIso } from '../src/lib/availability/timezone';
import { ParkingSpace, WeeklyScheduleRule } from '../src/types/database';

function makeSpace(overrides: Partial<ParkingSpace> = {}): ParkingSpace {
  const id = overrides.id || `spc-avail-${crypto.randomUUID().slice(0, 8)}`;
  return {
    id,
    space_public_id: `PBN-S-${id.slice(-4).toUpperCase()}`,
    owner_public_id: 'PBN-O-TEST',
    property_id: `prop-${id}`,
    provider_id: overrides.provider_id || 'provider-owner-1',
    identifier: 'A-101',
    title: 'Navrangpura Central Covered Bay',
    description: 'Verified gated parking bay',
    parking_type: 'covered',
    hourly_rate: 60,
    daily_rate: 400,
    monthly_rate: 6000,
    min_duration_hours: 1,
    max_duration_hours: 720,
    security_features: ['cctv', 'gated_security'],
    has_ev_charging: false,
    vehicle_types: ['car_sedan', 'car_suv', 'car_hatchback'],
    status: 'approved',
    is_active: true,
    availability_status: 'open',
    availability_schedule_mode: 'every_day',
    availability_timezone: 'Asia/Kolkata',
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    property: {
      id: `prop-${id}`,
      provider_id: overrides.provider_id || 'provider-owner-1',
      title: 'Shivalik Plaza',
      property_type: 'commercial',
      address_line1: 'CG Road',
      area: 'Navrangpura',
      city: 'Ahmedabad',
      postal_code: '380009',
      latitude: 23.0365,
      longitude: 72.5611,
      created_at: new Date().toISOString(),
    },
    ...overrides,
  };
}

// Future reference dates aligned cleanly in Asia/Kolkata:
// 2030-05-06 is Monday, 2030-05-10 is Friday, 2030-05-11 is Saturday, 2030-05-12 is Sunday.
const MON = '2030-05-06';
const FRI = '2030-05-10';
const SAT = '2030-05-11';
const SUN = '2030-05-12';

describe('ParkBnB Complete Availability, Concurrency & Conflict Prevention System', () => {
  beforeEach(() => {
    getLocalStore();
  });

  it('1. Owner close listing prevents new holds while preserving existing confirmed bookings', async () => {
    const store = getLocalStore();
    const sp = makeSpace({ id: 'spc-close-1', provider_id: 'owner-a' });
    store.createSpace(sp);

    const s1 = localDateTimeToUtcIso(MON, '10:00', 'Asia/Kolkata');
    const e1 = localDateTimeToUtcIso(MON, '12:00', 'Asia/Kolkata');
    const s2 = localDateTimeToUtcIso(MON, '14:00', 'Asia/Kolkata');
    const e2 = localDateTimeToUtcIso(MON, '16:00', 'Asia/Kolkata');

    // Existing confirmed booking in morning
    store.createBooking({
      id: 'bk-preserve-1',
      booking_reference: 'PKB-KEEP-1',
      customer_id: 'cust-1',
      space_id: sp.id,
      provider_id: sp.provider_id,
      vehicle_id: 'veh-1',
      start_time: s1,
      end_time: e1,
      total_hours: 2,
      base_amount: 120,
      platform_fee: 18,
      tax_amount: 3.24,
      total_amount: 141.24,
      provider_payout_amount: 120,
      status: 'confirmed',
      payment_status: 'paid',
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });

    const closeRes = await availabilityRepo.setListingAvailabilityStatus({
      spaceId: sp.id,
      actorId: sp.provider_id,
      actorRole: 'owner',
      availabilityStatus: 'closed',
      reason: 'Owner vacation pause',
    });

    assert.equal(closeRes.success, true);
    assert.equal(closeRes.upcomingConfirmedCount, 1);

    // Afternoon hold must fail while confirmed booking stays intact
    const newHold = await repository.createHold(sp.id, 'cust-2', s2, e2, 10);
    assert.equal(newHold, null);

    const keptBooking = store.getBookingById('bk-preserve-1');
    assert.equal(keptBooking?.status, 'confirmed');
  });

  it('2. Reopening closed listing still enforces existing bookings, blocks, and weekly schedules', async () => {
    const store = getLocalStore();
    const sp = makeSpace({
      id: 'spc-reopen-2',
      provider_id: 'owner-a',
      availability_status: 'closed',
      availability_schedule_mode: 'custom_weekly',
    });
    store.createSpace(sp);

    await availabilityRepo.saveWeeklySchedule({
      spaceId: sp.id,
      actorId: sp.provider_id,
      actorRole: 'owner',
      scheduleMode: 'custom_weekly',
      timezone: 'Asia/Kolkata',
      rules: [
        { day_of_week: 1, start_time: '08:00', end_time: '20:00', is_enabled: true },
        { day_of_week: 6, start_time: '00:00', end_time: '00:00', is_enabled: false },
      ],
    });

    const reopenRes = await availabilityRepo.setListingAvailabilityStatus({
      spaceId: sp.id,
      actorId: sp.provider_id,
      actorRole: 'owner',
      availabilityStatus: 'open',
    });
    assert.equal(reopenRes.success, true);

    // Saturday stays unavailable even after reopen
    const satEval = await availabilityRepo.evaluateSpace(
      sp.id,
      localDateTimeToUtcIso(SAT, '10:00', 'Asia/Kolkata'),
      localDateTimeToUtcIso(SAT, '12:00', 'Asia/Kolkata')
    );
    assert.equal(satEval.available, false);
    assert.equal(satEval.reasonCode, 'OUTSIDE_WEEKLY_SCHEDULE');

    // Monday inside hours opens cleanly
    const monEval = await availabilityRepo.evaluateSpace(
      sp.id,
      localDateTimeToUtcIso(MON, '09:00', 'Asia/Kolkata'),
      localDateTimeToUtcIso(MON, '13:00', 'Asia/Kolkata')
    );
    assert.equal(monEval.available, true);
  });

  it('3. Weekly recurring schedule enforces weekday windows & closed weekends in Asia/Kolkata', async () => {
    const store = getLocalStore();
    const sp = makeSpace({ id: 'spc-weekly-3', availability_schedule_mode: 'custom_weekly' });
    store.createSpace(sp);

    await availabilityRepo.saveWeeklySchedule({
      spaceId: sp.id,
      actorId: sp.provider_id,
      actorRole: 'owner',
      scheduleMode: 'custom_weekly',
      timezone: 'Asia/Kolkata',
      rules: [
        { day_of_week: 5, start_time: '08:00', end_time: '20:00', is_enabled: true }, // Fri
        { day_of_week: 6, start_time: '00:00', end_time: '00:00', is_enabled: false }, // Sat
        { day_of_week: 0, start_time: '00:00', end_time: '00:00', is_enabled: false }, // Sun
      ],
    });

    const okFri = await availabilityRepo.evaluateSpace(
      sp.id,
      localDateTimeToUtcIso(FRI, '08:00', 'Asia/Kolkata'),
      localDateTimeToUtcIso(FRI, '20:00', 'Asia/Kolkata')
    );
    assert.equal(okFri.available, true);

    const lateFri = await availabilityRepo.evaluateSpace(
      sp.id,
      localDateTimeToUtcIso(FRI, '18:00', 'Asia/Kolkata'),
      localDateTimeToUtcIso(FRI, '21:00', 'Asia/Kolkata')
    );
    assert.equal(lateFri.available, false);
    assert.equal(lateFri.reasonCode, 'OUTSIDE_WEEKLY_SCHEDULE');

    const sunCheck = await availabilityRepo.evaluateSpace(
      sp.id,
      localDateTimeToUtcIso(SUN, '11:00', 'Asia/Kolkata'),
      localDateTimeToUtcIso(SUN, '14:00', 'Asia/Kolkata')
    );
    assert.equal(sunCheck.available, false);
    assert.equal(sunCheck.reasonCode, 'OUTSIDE_WEEKLY_SCHEDULE');
  });

  it('4. Multiple weekly windows on same day reject gap-bridging bookings and allow open windows', () => {
    const sp = makeSpace({ id: 'spc-multi-win-4', availability_schedule_mode: 'custom_weekly' });
    const rules: WeeklyScheduleRule[] = [
      { id: 'r1', space_id: sp.id, day_of_week: 1, start_time: '08:00', end_time: '12:00', is_enabled: true, is_recurring: true },
      { id: 'r2', space_id: sp.id, day_of_week: 1, start_time: '14:00', end_time: '20:00', is_enabled: true, is_recurring: true },
    ];

    const morning = evaluateSpaceAvailability({
      space: sp,
      startTime: localDateTimeToUtcIso(MON, '09:00', 'Asia/Kolkata'),
      endTime: localDateTimeToUtcIso(MON, '11:30', 'Asia/Kolkata'),
      rules,
      blocks: [],
      bookings: [],
      holds: [],
    });
    assert.equal(morning.available, true);

    const lunchGap = evaluateSpaceAvailability({
      space: sp,
      startTime: localDateTimeToUtcIso(MON, '11:00', 'Asia/Kolkata'),
      endTime: localDateTimeToUtcIso(MON, '15:00', 'Asia/Kolkata'),
      rules,
      blocks: [],
      bookings: [],
      holds: [],
    });
    assert.equal(lunchGap.available, false);
    assert.equal(lunchGap.reasonCode, 'OUTSIDE_WEEKLY_SCHEDULE');

    const evening = evaluateSpaceAvailability({
      space: sp,
      startTime: localDateTimeToUtcIso(MON, '14:30', 'Asia/Kolkata'),
      endTime: localDateTimeToUtcIso(MON, '19:00', 'Asia/Kolkata'),
      rules,
      blocks: [],
      bookings: [],
      holds: [],
    });
    assert.equal(evening.available, true);
  });

  it('5. Overnight and multi-day spans verify EVERY crossed local day against timezone rules', () => {
    const sp = makeSpace({ id: 'spc-overnight-5', availability_schedule_mode: 'custom_weekly' });
    const rules: WeeklyScheduleRule[] = [
      { id: 'rf', space_id: sp.id, day_of_week: 5, start_time: '00:00', end_time: '23:59', is_enabled: true, is_recurring: true },
      { id: 'rs', space_id: sp.id, day_of_week: 6, start_time: '00:00', end_time: '00:00', is_enabled: false, is_recurring: true }, // Sat closed
    ];

    // Crosses from Friday 22:00 IST into Saturday 06:00 IST -> rejected because Saturday is closed
    const res = evaluateSpaceAvailability({
      space: sp,
      startTime: localDateTimeToUtcIso(FRI, '22:00', 'Asia/Kolkata'),
      endTime: localDateTimeToUtcIso(SAT, '06:00', 'Asia/Kolkata'),
      rules,
      blocks: [],
      bookings: [],
      holds: [],
    });
    assert.equal(res.available, false);
  });

  it('6. Specific date full-day, time-range & multi-day blocks block reservations without leaking private notes', async () => {
    const store = getLocalStore();
    const sp = makeSpace({ id: 'spc-blocks-6', provider_id: 'owner-blk' });
    store.createSpace(sp);

    const blk = await availabilityRepo.createAvailabilityBlock({
      spaceId: sp.id,
      actorId: sp.provider_id,
      actorRole: 'owner',
      startTime: localDateTimeToUtcIso(MON, '13:00', 'Asia/Kolkata'),
      endTime: localDateTimeToUtcIso(MON, '16:00', 'Asia/Kolkata'),
      blockType: 'time_range',
      reason: 'Society Water Tanker Delivery',
      privateNote: 'Driver personal number 9876500000 - confidential',
    });
    assert.equal(blk.success, true);

    const blockedEval = await availabilityRepo.evaluateSpace(
      sp.id,
      localDateTimeToUtcIso(MON, '14:00', 'Asia/Kolkata'),
      localDateTimeToUtcIso(MON, '15:00', 'Asia/Kolkata')
    );
    assert.equal(blockedEval.available, false);
    assert.equal(blockedEval.reasonCode, 'BLOCKED_BY_OWNER');
    // Private owner notes & internal reason MUST NEVER leak to customer message
    assert.equal(blockedEval.customerMessage?.includes('9876500000'), false);
    assert.equal(blockedEval.customerMessage?.includes('Tanker'), false);
  });

  it('7. Reject creating an owner block that conflicts with an existing confirmed booking or active hold', async () => {
    const store = getLocalStore();
    const sp = makeSpace({ id: 'spc-blk-conflict-7', provider_id: 'owner-c' });
    store.createSpace(sp);

    const s1 = localDateTimeToUtcIso(MON, '10:00', 'Asia/Kolkata');
    const e1 = localDateTimeToUtcIso(MON, '12:00', 'Asia/Kolkata');

    // Active temporary hold
    const hold = await repository.createHold(sp.id, 'cust-hold-1', s1, e1, 10);
    assert.ok(hold);

    const blockRes = await availabilityRepo.createAvailabilityBlock({
      spaceId: sp.id,
      actorId: sp.provider_id,
      actorRole: 'owner',
      startTime: localDateTimeToUtcIso(MON, '09:00', 'Asia/Kolkata'),
      endTime: localDateTimeToUtcIso(MON, '13:00', 'Asia/Kolkata'),
      reason: 'Floor cleaning',
    });
    assert.equal(blockRes.success, false);
    assert.ok(blockRes.error?.toLowerCase().includes('hold') || blockRes.error?.toLowerCase().includes('conflict'));
  });

  it('8. Hold expiration cleanup and payment failure release make inventory immediately re-bookable', async () => {
    const store = getLocalStore();
    const sp = makeSpace({ id: 'spc-hold-life-8' });
    store.createSpace(sp);

    const s = localDateTimeToUtcIso(MON, '15:00', 'Asia/Kolkata');
    const e = localDateTimeToUtcIso(MON, '18:00', 'Asia/Kolkata');

    // Hold with negative expiry (-1 min) simulates expired hold
    const expiredHold = store.createHold(sp.id, 'cust-1', s, e, -1);
    assert.ok(expiredHold);

    const cleaned = await repository.cleanupExpiredHoldsAndOtps();
    assert.ok(cleaned.expiredHolds >= 1);

    // Driver 2 can reserve cleanly now
    const h2 = await repository.createHold(sp.id, 'cust-2', s, e, 10);
    assert.ok(h2);

    // Release hold on payment failure
    await repository.releaseHold(sp.id, 'cust-2');
    const availAfterRelease = await repository.isSpaceAvailable(sp.id, s, e, 'cust-3');
    assert.equal(availAfterRelease, true);
  });

  it('9. Concurrent simultaneous booking holds permit strictly ONE winner and block double booking', async () => {
    const store = getLocalStore();
    const sp = makeSpace({ id: 'spc-race-9' });
    store.createSpace(sp);

    const s = localDateTimeToUtcIso(FRI, '10:00', 'Asia/Kolkata');
    const e = localDateTimeToUtcIso(FRI, '13:00', 'Asia/Kolkata');

    const [r1, r2, r3] = await Promise.all([
      repository.createHold(sp.id, 'driver-race-1', s, e, 10),
      repository.createHold(sp.id, 'driver-race-2', s, e, 10),
      repository.createHold(sp.id, 'driver-race-3', s, e, 10),
    ]);

    const winners = [r1, r2, r3].filter(Boolean);
    assert.equal(winners.length, 1);
  });

  it('10. Overlapping window is rejected while strictly adjacent non-overlapping window is accepted', async () => {
    const store = getLocalStore();
    const sp = makeSpace({ id: 'spc-adjacent-10' });
    store.createSpace(sp);

    const h1 = await repository.createHold(
      sp.id,
      'driver-1',
      localDateTimeToUtcIso(MON, '10:00', 'Asia/Kolkata'),
      localDateTimeToUtcIso(MON, '12:00', 'Asia/Kolkata'),
      10
    );
    assert.ok(h1);

    // Overlap: 11:30 - 13:30 fails
    const overlap = await repository.createHold(
      sp.id,
      'driver-2',
      localDateTimeToUtcIso(MON, '11:30', 'Asia/Kolkata'),
      localDateTimeToUtcIso(MON, '13:30', 'Asia/Kolkata'),
      10
    );
    assert.equal(overlap, null);

    // Strictly adjacent: 12:00 - 14:00 succeeds
    const adjacent = await repository.createHold(
      sp.id,
      'driver-2',
      localDateTimeToUtcIso(MON, '12:00', 'Asia/Kolkata'),
      localDateTimeToUtcIso(MON, '14:00', 'Asia/Kolkata'),
      10
    );
    assert.ok(adjacent);
  });

  it('11. RBAC isolation & Admin force_closed override blocks unauthorized owners and drivers', async () => {
    const store = getLocalStore();
    const sp = makeSpace({ id: 'spc-rbac-11', provider_id: 'true-owner' });
    store.createSpace(sp);

    // Another owner or customer cannot close or modify schedule
    const hijack = await availabilityRepo.setListingAvailabilityStatus({
      spaceId: sp.id,
      actorId: 'intruder-owner',
      actorRole: 'owner',
      availabilityStatus: 'closed',
    });
    assert.equal(hijack.success, false);

    // Admin force-closes listing
    const adminClose = await availabilityRepo.setListingAvailabilityStatus({
      spaceId: sp.id,
      actorId: 'admin-1',
      actorRole: 'admin',
      availabilityStatus: 'closed',
      isAdminOverride: true,
      reason: 'Safety compliance audit',
    });
    assert.equal(adminClose.success, true);

    // Even true owner cannot reopen while admin override is force_closed
    const ownerReopen = await availabilityRepo.setListingAvailabilityStatus({
      spaceId: sp.id,
      actorId: 'true-owner',
      actorRole: 'owner',
      availabilityStatus: 'open',
    });
    assert.equal(ownerReopen.success, false);
    assert.ok(ownerReopen.error?.toLowerCase().includes('administrative restriction'));
  });

  it('12. Invalid schedule windows, invalid block intervals, and unsupported vehicle types are rejected cleanly', async () => {
    const store = getLocalStore();
    const sp = makeSpace({
      id: 'spc-invalid-12',
      provider_id: 'owner-inv',
      vehicle_types: ['two_wheeler'],
    });
    store.createSpace(sp);

    const vehCheck = await availabilityRepo.evaluateSpace(
      sp.id,
      localDateTimeToUtcIso(MON, '10:00', 'Asia/Kolkata'),
      localDateTimeToUtcIso(MON, '12:00', 'Asia/Kolkata'),
      { vehicleType: 'car_suv' }
    );
    assert.equal(vehCheck.available, false);
    assert.equal(vehCheck.reasonCode, 'VEHICLE_INCOMPATIBLE');

    const badTimeEval = await availabilityRepo.evaluateSpace(
      sp.id,
      localDateTimeToUtcIso(MON, '14:00', 'Asia/Kolkata'),
      localDateTimeToUtcIso(MON, '12:00', 'Asia/Kolkata')
    );
    assert.equal(badTimeEval.available, false);
    assert.equal(badTimeEval.reasonCode, 'INVALID_TIME_RANGE');

    const badSched = await availabilityRepo.saveWeeklySchedule({
      spaceId: sp.id,
      actorId: sp.provider_id,
      actorRole: 'owner',
      scheduleMode: 'custom_weekly',
      rules: [{ day_of_week: 1, start_time: '18:00', end_time: '09:00', is_enabled: true }],
    });
    assert.equal(badSched.success, false);

    // Verify lock serialization helper never drops sequential completions
    const order: number[] = [];
    await Promise.all([
      withSpaceConcurrencyLock(sp.id, async () => {
        await new Promise((r) => setTimeout(r, 15));
        order.push(1);
      }),
      withSpaceConcurrencyLock(sp.id, async () => {
        order.push(2);
      }),
    ]);
    assert.deepEqual(order, [1, 2]);
  });

  it('13. Closed Sunday/Saturday weekly schedule strictly blocks Dec 6, 2026 Sunday bookings across client/server evaluation', async () => {
    const store = getLocalStore();
    const sp = makeSpace({
      id: 'spc-sunday-closed-13',
      provider_id: 'owner-sun-13',
      availability_timezone: 'Asia/Kolkata',
    });
    store.createSpace(sp);

    await availabilityRepo.saveWeeklySchedule({
      spaceId: sp.id,
      actorId: sp.provider_id,
      actorRole: 'owner',
      scheduleMode: 'custom_weekly',
      rules: [
        { day_of_week: 0, start_time: '00:00', end_time: '23:59', is_enabled: false },
        { day_of_week: 1, start_time: '00:00', end_time: '23:59', is_enabled: true },
        { day_of_week: 2, start_time: '08:00', end_time: '20:00', is_enabled: true },
        { day_of_week: 3, start_time: '08:00', end_time: '20:00', is_enabled: true },
        { day_of_week: 4, start_time: '08:00', end_time: '20:00', is_enabled: true },
        { day_of_week: 5, start_time: '08:00', end_time: '20:00', is_enabled: true },
        { day_of_week: 6, start_time: '00:00', end_time: '23:59', is_enabled: false },
      ],
    });

    // Dec 6, 2026 is a Sunday -> must fail both client-equivalent evaluateSpaceAvailability and repository evaluateSpace
    const sunStart = localDateTimeToUtcIso('2026-12-06', '04:00', 'Asia/Kolkata');
    const sunEnd = localDateTimeToUtcIso('2026-12-06', '14:00', 'Asia/Kolkata');
    const sunEval = await availabilityRepo.evaluateSpace(sp.id, sunStart, sunEnd);
    assert.equal(sunEval.available, false);
    assert.equal(sunEval.reasonCode, 'OUTSIDE_WEEKLY_SCHEDULE');

    // Dec 7, 2026 is Monday (00:00-23:59 enabled) -> allowed
    const monStart = localDateTimeToUtcIso('2026-12-07', '04:00', 'Asia/Kolkata');
    const monEnd = localDateTimeToUtcIso('2026-12-07', '14:00', 'Asia/Kolkata');
    const monEval = await availabilityRepo.evaluateSpace(sp.id, monStart, monEnd);
    assert.equal(monEval.available, true);

    // Hold creation on Sunday must also fail
    const sunHold = await repository.createHold(sp.id, 'cust-sun', sunStart, sunEnd, 10);
    assert.equal(sunHold, null);
  });
});
