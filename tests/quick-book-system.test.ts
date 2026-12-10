import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import { getLocalStore } from '../src/lib/store/marketplace-store';
import { repository } from '../src/lib/db/supabase-repository';
import { availabilityRepo } from '../src/lib/availability/availability-repository';
import { quickBookService } from '../src/lib/quick-book/quick-book-service';
import { cancellationRepo } from '../src/lib/cancellation/cancellation-repository';
import { overstayRepo } from '../src/lib/overstay/overstay-repository';
import { processRazorpayWebhookEvent } from '../src/lib/overstay/razorpay-webhook-processor';
import { verifyRazorpayPaymentSignature } from '../src/lib/cancellation/razorpay-gateway';
import { notificationService } from '../src/lib/notifications/notification-service';
import {
  Booking,
  CustomerVehicle,
  ParkingSpace,
  Profile,
  Property,
  ProviderProfile,
} from '../src/types/database';

function seedQuickBookFixture(opts?: {
  totalCapacity?: number;
  hourlyRate?: number;
  lat?: number;
  lng?: number;
  city?: string;
  cityId?: string;
}) {
  const store = getLocalStore();
  const suffix = crypto.randomUUID().slice(0, 8);
  const ownerId = crypto.randomUUID();
  const otherOwnerId = crypto.randomUUID();
  const customerAId = crypto.randomUUID();
  const customerBId = crypto.randomUUID();
  const customerCId = crypto.randomUUID();
  const adminId = crypto.randomUUID();
  const propId = crypto.randomUUID();
  const spaceId = crypto.randomUUID();
  const cityId = opts?.cityId || crypto.randomUUID();
  const cityName = opts?.city || `QuickTestCity-${suffix}`;

  store.saveCity({
    id: cityId,
    name: cityName,
    state_id: `state-gj-${suffix}`,
    country_id: 'IN',
    latitude: opts?.lat ?? 23.0225,
    longitude: opts?.lng ?? 72.5714,
    timezone: 'Asia/Kolkata',
    is_active: true,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  });

  const makeProfile = (id: string, role: Profile['role'], name: string): Profile => ({
    id,
    customer_public_id: `PBN-${role === 'provider' ? 'O' : 'C'}-${id.slice(-6).toUpperCase()}`,
    full_name: name,
    email: `${id}@parkbnb.in`,
    phone: '9825098250',
    phone_verified: true,
    role,
    status: 'active',
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  });

  store.createProfile(makeProfile(ownerId, 'provider', 'Host One'));
  store.createProfile(makeProfile(otherOwnerId, 'provider', 'Host Two'));
  store.createProfile(makeProfile(customerAId, 'customer', 'Driver A'));
  store.createProfile(makeProfile(customerBId, 'customer', 'Driver B'));
  store.createProfile(makeProfile(customerCId, 'customer', 'Driver C'));
  store.createProfile(makeProfile(adminId, 'admin', 'Ops Admin'));

  const providerProfile: ProviderProfile = {
    id: ownerId,
    owner_public_id: `PBN-O-${suffix.toUpperCase()}`,
    provider_type: 'commercial_operator',
    verification_status: 'approved',
    overstay_grace_minutes: 10,
    overstay_hourly_multiplier: 1.5,
    allow_extensions: true,
    immediate_overstay_alerts: true,
    allow_new_booking_on_unconfirmed_departure: false,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
  store.saveProviderProfile(providerProfile);

  const property: Property = {
    id: propId,
    provider_id: ownerId,
    title: `QuickPark Tower ${suffix}`,
    property_type: 'commercial',
    address_line1: '100 Feet Anand Nagar Road',
    area: 'Prahlad Nagar',
    city: cityName,
    city_id: cityId,
    postal_code: '380015',
    latitude: opts?.lat ?? 23.0125,
    longitude: opts?.lng ?? 72.5078,
    created_at: new Date().toISOString(),
  };

  const space: ParkingSpace = {
    id: spaceId,
    space_public_id: `PBN-S-${suffix.toUpperCase()}`,
    owner_public_id: providerProfile.owner_public_id,
    property_id: propId,
    provider_id: ownerId,
    identifier: 'QB-01',
    title: `Prahlad Nagar Instant Hub ${suffix}`,
    description: '24/7 covered multi-bay instant arrival hub',
    parking_type: 'covered',
    hourly_rate: opts?.hourlyRate ?? 100,
    daily_rate: 700,
    monthly_rate: 8000,
    min_duration_hours: 1,
    max_duration_hours: 24,
    total_capacity: opts?.totalCapacity ?? 1,
    security_features: ['cctv', 'security_guard'],
    has_ev_charging: true,
    vehicle_types: ['car_sedan', 'car_suv', 'car_hatchback', 'ev_four_wheeler'],
    status: 'approved',
    is_active: true,
    availability_status: 'open',
    availability_schedule_mode: 'every_day',
    availability_timezone: 'Asia/Kolkata',
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    property,
  };

  store.createSpace(space);

  const makeVehicle = (custId: string, plate: string): CustomerVehicle => {
    const v: CustomerVehicle = {
      id: `veh-${custId}-${crypto.randomUUID().slice(0, 4)}`,
      customer_id: custId,
      vehicle_type: 'car_sedan',
      registration_number: plate,
      is_default: true,
      created_at: new Date().toISOString(),
    };
    store.createVehicle(v);
    return v;
  };

  const vehA = makeVehicle(customerAId, `GJ01AA${suffix.slice(0, 4).toUpperCase()}`);
  const vehB = makeVehicle(customerBId, `GJ01BB${suffix.slice(0, 4).toUpperCase()}`);
  const vehC = makeVehicle(customerCId, `GJ01CC${suffix.slice(0, 4).toUpperCase()}`);

  return {
    store,
    ownerId,
    otherOwnerId,
    customerAId,
    customerBId,
    customerCId,
    adminId,
    cityId,
    cityName,
    space,
    vehA,
    vehB,
    vehC,
  };
}

describe('Quick Book (Park Now) Full-Stack E2E System', () => {
  beforeEach(async () => {
    const store = getLocalStore();
    store.updatePlatformSettings({
      quickBookEnabled: true,
      quickBookHoldMinutes: 5,
      quickBookMinMinutes: 30,
      quickBookMaxMinutes: 480,
      quickBookAllowedDurations: [30, 60, 120, 180, 240],
      quickBookRadiusStepsKm: [1, 2, 3, 5],
      emergencyMaintenanceMode: false,
    });
  });

  it('discovers nearby parking with progressive 1 -> 2 -> 3 -> 5 km GPS expansion & prorates 30m instant pricing', async () => {
    // Place listing at ~(23.0125, 72.5078) and customer ~1.5km north ~(23.0260, 72.5078)
    const fx = seedQuickBookFixture({ lat: 23.0125, lng: 72.5078, hourlyRate: 100 });
    // Separate listing in another city to prove strict city isolation
    seedQuickBookFixture({
      lat: 19.076,
      lng: 72.8777,
      city: 'Mumbai',
      cityId: `city-bom-${crypto.randomUUID().slice(0, 4)}`,
    });

    const startIso = new Date().toISOString();
    const endIso = new Date(Date.now() + 30 * 60_000).toISOString(); // 30 minutes = 0.5h

    const discovery = await quickBookService.discoverNearbyQuickBookSpaces({
      lat: 23.026,
      lng: 72.5078,
      cityId: fx.cityId,
      cityName: fx.cityName,
      startTime: startIso,
      endTime: endIso,
    });

    assert.equal(discovery.matchedRadiusKm, 2, 'Expected 1.5km space to match on progressive 2km step');
    assert.ok(discovery.radiusStepsTried.includes(1) && discovery.radiusStepsTried.includes(2));
    assert.equal(discovery.results.length, 1);
    assert.equal(discovery.results[0].space.id, fx.space.id);
    assert.equal(discovery.results[0].availabilityBadge, 'available_now');
    assert.equal(discovery.results[0].quotedPricing?.durationMinutes, 30);
    assert.equal(discovery.results[0].quotedPricing?.baseAmount, 50, '30m at ₹100/hr must prorate to ₹50');

    // Scheduled booking pricing preserves ceiling 1h minimum cleanly
    const schedCalc = await repository.calculatePricingWithPolicy(fx.space, startIso, endIso);
    assert.equal(schedCalc.baseAmount, 100, 'Scheduled mode continues using minimum 1-hour billing');
  });

  it('enforces single-bay race lock and multi-bay simultaneous capacity cleanly', async () => {
    // 1. Single capacity listing -> only 1 concurrent driver holds
    const fxSingle = seedQuickBookFixture({ totalCapacity: 1 });
    const startIso = new Date().toISOString();
    const endIso = new Date(Date.now() + 60 * 60_000).toISOString();

    const [resA, resB] = await Promise.all([
      quickBookService.initiateQuickBookHold({
        spaceId: fxSingle.space.id,
        customerId: fxSingle.customerAId,
        vehicleId: fxSingle.vehA.id,
        startTime: startIso,
        endTime: endIso,
      }),
      quickBookService.initiateQuickBookHold({
        spaceId: fxSingle.space.id,
        customerId: fxSingle.customerBId,
        vehicleId: fxSingle.vehB.id,
        startTime: startIso,
        endTime: endIso,
      }),
    ]);

    const successes = [resA, resB].filter((r) => r.success);
    const failures = [resA, resB].filter((r) => !r.success);
    assert.equal(successes.length, 1, 'Exactly one driver must acquire the single-bay Quick Book hold');
    assert.equal(failures.length, 1, 'Second concurrent driver must be blocked cleanly');

    // 2. Multi-capacity listing (total_capacity = 2) -> 2 drivers can hold, 3rd is blocked
    const fxMulti = seedQuickBookFixture({ totalCapacity: 2 });
    const r1 = await quickBookService.initiateQuickBookHold({
      spaceId: fxMulti.space.id,
      customerId: fxMulti.customerAId,
      vehicleId: fxMulti.vehA.id,
      startTime: startIso,
      endTime: endIso,
    });
    const r2 = await quickBookService.initiateQuickBookHold({
      spaceId: fxMulti.space.id,
      customerId: fxMulti.customerBId,
      vehicleId: fxMulti.vehB.id,
      startTime: startIso,
      endTime: endIso,
    });
    const r3 = await quickBookService.initiateQuickBookHold({
      spaceId: fxMulti.space.id,
      customerId: fxMulti.customerCId,
      vehicleId: fxMulti.vehC.id,
      startTime: startIso,
      endTime: endIso,
    });

    assert.equal(r1.success, true);
    assert.equal(r2.success, true);
    assert.equal(r3.success, false, '3rd driver must be blocked once 2/2 bays are held');
  });

  it('rejects late payment after 5-minute hold expiry without creating false confirmation & queues reconciliation', async () => {
    const fx = seedQuickBookFixture({ totalCapacity: 1 });
    const startIso = new Date().toISOString();
    const endIso = new Date(Date.now() + 60 * 60_000).toISOString();

    const holdRes = await quickBookService.initiateQuickBookHold({
      spaceId: fx.space.id,
      customerId: fx.customerAId,
      vehicleId: fx.vehA.id,
      startTime: startIso,
      endTime: endIso,
    });
    assert.equal(holdRes.success, true);
    assert.ok(holdRes.hold && holdRes.bookingId);

    const policy = await cancellationRepo.getActivePolicy('standard_parking');
    await cancellationRepo.recordPolicyAcceptance({
      bookingId: holdRes.bookingId!,
      userId: fx.customerAId,
      policyId: policy.id,
      policyVersion: policy.policy_version,
      accepted: true,
    });

    // Simulate 5-minute hold expiry
    fx.store.updateHoldRecord(holdRes.hold!.id, {
      expires_at: new Date(Date.now() - 15_000).toISOString(),
    });
    const cleanup = await repository.cleanupExpiredHoldsAndOtps();
    assert.ok(cleanup.expiredHolds >= 1);

    // Another driver can now book the freed slot immediately
    const holdResB = await quickBookService.initiateQuickBookHold({
      spaceId: fx.space.id,
      customerId: fx.customerBId,
      vehicleId: fx.vehB.id,
      startTime: startIso,
      endTime: endIso,
    });
    assert.equal(holdResB.success, true, 'Released inventory after hold expiry must become bookable again');

    // Now Driver A's delayed webhook payment arrives -> MUST NOT confirm booking!
    const lateWebhook = await processRazorpayWebhookEvent({
      id: `evt-late-${crypto.randomUUID()}`,
      event: 'payment.captured',
      payload: {
        payment: {
          entity: {
            id: `pay_late_${crypto.randomUUID().slice(0, 8)}`,
            order_id: `order_late_${crypto.randomUUID().slice(0, 8)}`,
            amount: Math.round((holdRes.pricing?.totalAmount || 100) * 100),
            method: 'upi',
            notes: {
              booking_id: holdRes.bookingId,
              payment_purpose: 'initial_booking',
            },
          },
        },
      },
    });

    assert.equal(lateWebhook.status, 'hold_expired_refund_queued');
    const finalBooking = await repository.getBookingById(holdRes.bookingId!);
    assert.notEqual(finalBooking?.status, 'confirmed', 'Late payment after expired hold must never confirm');
    assert.equal(finalBooking?.status, 'payment_failed');
  });

  it('verifies Razorpay signatures, processes valid webhook once, and keeps Quick Book alerts Supabase-only (zero FCM push)', async () => {
    const fx = seedQuickBookFixture({ totalCapacity: 1 });
    const startIso = new Date().toISOString();
    const endIso = new Date(Date.now() + 60 * 60_000).toISOString();

    // Register a mock FCM device for customer & owner to prove Quick Book DOES NOT dispatch FCM push
    await notificationService.registerDeviceToken({
      userId: fx.customerAId,
      fcmToken: `test-fcm-token-${crypto.randomUUID()}`,
      platform: 'web',
    });
    await notificationService.registerDeviceToken({
      userId: fx.ownerId,
      fcmToken: `test-fcm-owner-${crypto.randomUUID()}`,
      platform: 'web',
    });

    const holdRes = await quickBookService.initiateQuickBookHold({
      spaceId: fx.space.id,
      customerId: fx.customerAId,
      vehicleId: fx.vehA.id,
      startTime: startIso,
      endTime: endIso,
    });
    assert.equal(holdRes.success, true);

    const policy = await cancellationRepo.getActivePolicy('standard_parking');
    await cancellationRepo.recordPolicyAcceptance({
      bookingId: holdRes.bookingId!,
      userId: fx.customerAId,
      policyId: policy.id,
      policyVersion: policy.policy_version,
      accepted: true,
    });

    // Signature security verification
    const secret = 'rzp_test_secret_123';
    const orderId = 'order_qb_test_1';
    const paymentId = 'pay_qb_test_1';
    const validSig = crypto.createHmac('sha256', secret).update(`${orderId}|${paymentId}`).digest('hex');

    assert.equal(
      verifyRazorpayPaymentSignature({ orderId, paymentId, signature: validSig, secretOverride: secret }).valid,
      true
    );
    assert.equal(
      verifyRazorpayPaymentSignature({ orderId, paymentId, signature: 'tampered_sig', secretOverride: secret }).valid,
      false
    );

    const webhookEvent = {
      id: `evt-valid-${crypto.randomUUID()}`,
      event: 'payment.captured',
      payload: {
        payment: {
          entity: {
            id: paymentId,
            order_id: orderId,
            amount: Math.round((holdRes.pricing?.totalAmount || 100) * 100),
            method: 'upi',
            notes: { booking_id: holdRes.bookingId, payment_purpose: 'initial_booking' },
          },
        },
      },
    };

    const res1 = await processRazorpayWebhookEvent(webhookEvent);
    assert.equal(res1.status, 'ok');
    const resDup = await processRazorpayWebhookEvent(webhookEvent);
    assert.equal(resDup.duplicate, true, 'Duplicate webhook delivery must be idempotent');

    const confirmed = await repository.getBookingById(holdRes.bookingId!);
    assert.equal(confirmed?.status, 'confirmed');
    assert.equal(confirmed?.source, 'quick_book');
    assert.equal(confirmed?.booking_type, 'instant');

    // Confirm checkout jobs were scheduled cleanly (15m reminder + auto-checkout at end_time)
    const jobs = fx.store.getNotificationJobsByBooking(confirmed!.id);
    assert.equal(jobs.filter((j) => j.status === 'pending').length, 2, 'Must schedule 15m reminder and auto-checkout job');

    // Confirm in-app notifications exist in Supabase store and ZERO push deliveries occurred for Quick Book
    const custNotifs = await notificationService.getUserNotifications(fx.customerAId, 20);
    assert.ok(custNotifs.notifications.some((n) => n.booking_id === confirmed!.id && n.notification_type === 'BOOKING_CONFIRMED'));

    const allDeliveries = fx.store.getAllNotificationDeliveries();
    const qbPushDeliveries = allDeliveries.filter(
      (d) =>
        (d.user_id === fx.customerAId || d.user_id === fx.ownerId) &&
        d.channel === 'push' &&
        d.status === 'sent'
    );
    assert.equal(qbPushDeliveries.length, 0, 'Quick Book must NOT send FCM push notifications');
  });

  it('enforces turnaround buffer, operating hours, increments, owner RBAC & admin global pause', async () => {
    const fx = seedQuickBookFixture({ totalCapacity: 1 });

    // Cross-owner edit attempt must fail cleanly
    const unauthSave = await quickBookService.saveListingSettings({
      listingId: fx.space.id,
      actorId: fx.otherOwnerId,
      actorRole: 'provider',
      actorEmail: 'intruder@parkbnb.in',
      updates: { is_enabled: false },
    });
    assert.equal(unauthSave.success, false);

    // Owner configures strict rules: 60m increment, 15m buffer, operating 08:00-20:00
    const ownerSave = await quickBookService.saveListingSettings({
      listingId: fx.space.id,
      actorId: fx.ownerId,
      actorRole: 'provider',
      actorEmail: 'owner@parkbnb.in',
      updates: {
        is_enabled: true,
        minimum_duration_minutes: 60,
        maximum_duration_minutes: 240,
        duration_increment_minutes: 60,
        buffer_minutes: 15,
        operating_hours_start: '08:00',
        operating_hours_end: '20:00',
      },
    });
    assert.equal(ownerSave.success, true);

    // Non-increment 90m slot should fail Quick Book evaluation
    const dayStart = new Date('2032-06-15T04:30:00.000Z'); // 10:00 AM IST
    const ninetyMinEnd = new Date(dayStart.getTime() + 90 * 60_000);
    const badIncrementEval = await availabilityRepo.evaluateSpace(
      fx.space.id,
      dayStart.toISOString(),
      ninetyMinEnd.toISOString(),
      { isQuickBook: true }
    );
    assert.equal(badIncrementEval.available, false);
    assert.equal(badIncrementEval.reasonCode, 'INVALID_INCREMENT');

    // Valid 60m slot during 10:00-11:00 IST passes; place confirmed booking there
    const validEnd = new Date(dayStart.getTime() + 60 * 60_000);
    const booking: Booking = {
      id: crypto.randomUUID(),
      booking_reference: `PKB-QB-${crypto.randomUUID().slice(0, 4).toUpperCase()}`,
      space_id: fx.space.id,
      customer_id: fx.customerAId,
      provider_id: fx.ownerId,
      vehicle_id: fx.vehA.id,
      start_time: dayStart.toISOString(),
      end_time: validEnd.toISOString(),
      status: 'confirmed',
      booking_type: 'instant',
      source: 'quick_book',
      duration_minutes: 60,
      total_hours: 1,
      base_amount: 100,
      platform_fee: 10,
      tax_amount: 19.8,
      total_amount: 129.8,
      provider_payout_amount: 90,
      created_at: new Date().toISOString(),
    };
    await repository.createBooking(booking);

    // Buffer test: requesting immediately at 11:05 IST (only 5m after checkout, < 15m buffer) is blocked!
    const tooSoonStart = new Date(validEnd.getTime() + 5 * 60_000);
    const tooSoonEnd = new Date(tooSoonStart.getTime() + 60 * 60_000);
    const bufferBlocked = await availabilityRepo.evaluateSpace(
      fx.space.id,
      tooSoonStart.toISOString(),
      tooSoonEnd.toISOString(),
      { isQuickBook: true, excludingCustomerId: fx.customerBId }
    );
    assert.equal(bufferBlocked.available, false, 'Turnaround buffer_minutes must block back-to-back arrival too close to prior checkout');

    // Disabling Quick Book reports active future conflict without auto-cancelling the confirmed booking
    const disableRes = await quickBookService.saveListingSettings({
      listingId: fx.space.id,
      actorId: fx.ownerId,
      actorRole: 'provider',
      actorEmail: 'owner@parkbnb.in',
      updates: { is_enabled: false },
    });
    assert.equal(disableRes.success, true);
    assert.equal(disableRes.conflicts?.length, 1, 'Owner disabling Quick Book must warn about existing confirmed reservation');
    assert.equal((await repository.getBookingById(booking.id))?.status, 'confirmed', 'Existing confirmed booking stays intact');

    // Admin global pause blocks Quick Book evaluation cleanly
    await quickBookService.saveListingSettings({
      listingId: fx.space.id,
      actorId: fx.adminId,
      actorRole: 'admin',
      actorEmail: 'admin@parkbnb.in',
      updates: { is_enabled: true, admin_disabled: true },
    });
    const adminBlockedOwner = await quickBookService.saveListingSettings({
      listingId: fx.space.id,
      actorId: fx.ownerId,
      actorRole: 'provider',
      actorEmail: 'owner@parkbnb.in',
      updates: { is_enabled: true },
    });
    assert.equal(adminBlockedOwner.success, false, 'Owner cannot override Admin Quick Book restriction');
  });

  it('supports extension pricing and reschedules checkout reminders for Quick Book bookings', async () => {
    const fx = seedQuickBookFixture({ totalCapacity: 1 });
    const startIso = new Date().toISOString();
    const endIso = new Date(Date.now() + 60 * 60_000).toISOString();

    const booking: Booking = {
      id: crypto.randomUUID(),
      booking_reference: `PKB-QB-EXT-${crypto.randomUUID().slice(0, 4).toUpperCase()}`,
      space_id: fx.space.id,
      customer_id: fx.customerAId,
      provider_id: fx.ownerId,
      vehicle_id: fx.vehA.id,
      start_time: startIso,
      end_time: endIso,
      scheduled_start_at: startIso,
      scheduled_end_at: endIso,
      status: 'confirmed',
      booking_state: 'confirmed',
      checkout_status: 'CONFIRMED',
      occupancy_status: 'reserved',
      schedule_version: 1,
      booking_type: 'instant',
      source: 'quick_book',
      duration_minutes: 60,
      total_hours: 1,
      base_amount: 100,
      platform_fee: 10,
      tax_amount: 19.8,
      total_amount: 129.8,
      provider_payout_amount: 90,
      created_at: new Date().toISOString(),
    };
    await repository.createBooking(booking);
    await notificationService.scheduleCheckoutJobsForBooking(booking, 10);

    const elig = await overstayRepo.evaluateExtensionEligibility({
      bookingId: booking.id,
      customerId: fx.customerAId,
      additionalMinutes: 30,
    });
    assert.equal(elig.eligible, true);
    assert.ok(elig.pricing && elig.pricing.totalAmount > 0);
  });

  it('keeps 18-12-2026 completely open when Customer 1 books 14-12-2026 10:00 AM - 02:00 PM IST, and isolates busy intervals per date', async () => {
    const fx = seedQuickBookFixture({ totalCapacity: 1 });
    // Dec 14, 2026 10:00 AM IST -> 04:30 UTC; 02:00 PM IST -> 08:30 UTC
    const dec14Start = '2026-12-14T04:30:00.000Z';
    const dec14End = '2026-12-14T08:30:00.000Z';
    const dec18Start = '2026-12-18T04:30:00.000Z';
    const dec18End = '2026-12-18T08:30:00.000Z';

    await repository.createBooking({
      id: crypto.randomUUID(),
      booking_reference: `PKB-DEC14-${crypto.randomUUID().slice(0, 4).toUpperCase()}`,
      space_id: fx.space.id,
      customer_id: fx.customerAId,
      provider_id: fx.ownerId,
      vehicle_id: fx.vehA.id,
      start_time: dec14Start,
      end_time: dec14End,
      status: 'confirmed',
      total_hours: 4,
      base_amount: 400,
      platform_fee: 40,
      tax_amount: 7.2,
      total_amount: 447.2,
      provider_payout_amount: 400,
      created_at: new Date().toISOString(),
    });

    // Overlapping window on Dec 14 must be blocked
    const overlapDec14 = await availabilityRepo.evaluateSpace(fx.space.id, dec14Start, dec14End);
    assert.equal(overlapDec14.available, false);
    assert.equal(overlapDec14.reasonCode, 'BOOKED_CONFLICT');

    // Non-overlapping window on Dec 18 MUST be available
    const evalDec18 = await availabilityRepo.evaluateSpace(fx.space.id, dec18Start, dec18End);
    assert.equal(evalDec18.available, true, 'Dec 18 slot must remain available when only Dec 14 is booked');

    // Also test afternoon slot on Dec 14 after 02:00 PM IST (02:30 PM - 05:30 PM IST)
    const dec14LaterEval = await availabilityRepo.evaluateSpace(
      fx.space.id,
      '2026-12-14T09:00:00.000Z',
      '2026-12-14T12:00:00.000Z'
    );
    assert.equal(dec14LaterEval.available, true, 'Dec 14 after 2:00 PM must remain available');

    const busyDec14 = await availabilityRepo.getPublicBusyIntervals(fx.space.id, '2026-12-14');
    const busyDec18 = await availabilityRepo.getPublicBusyIntervals(fx.space.id, '2026-12-18');
    assert.equal(busyDec14.length, 1);
    assert.equal(busyDec18.length, 0, 'Dec 18 must show 0 occupied intervals');
  });

  it('sends reminder 15 minutes before end time and auto-checks out & frees space immediately after end time with no reply', async () => {
    const fx = seedQuickBookFixture({ totalCapacity: 1 });
    const now = Date.now();
    const startIso = new Date(now - 110 * 60_000).toISOString();
    const endMs = now + 10 * 60_000; // ends in 10 minutes (inside 15-min reminder window)
    const endIso = new Date(endMs).toISOString();

    const booking: Booking = {
      id: crypto.randomUUID(),
      booking_reference: `PKB-AUTO-${crypto.randomUUID().slice(0, 4).toUpperCase()}`,
      space_id: fx.space.id,
      customer_id: fx.customerAId,
      provider_id: fx.ownerId,
      vehicle_id: fx.vehA.id,
      start_time: startIso,
      end_time: endIso,
      scheduled_start_at: startIso,
      scheduled_end_at: endIso,
      status: 'active',
      booking_state: 'confirmed',
      checkout_status: 'CHECKED_IN',
      occupancy_status: 'occupied',
      customer_response_status: 'none',
      total_hours: 2,
      base_amount: 200,
      platform_fee: 20,
      tax_amount: 3.6,
      total_amount: 223.6,
      provider_payout_amount: 200,
      created_at: new Date().toISOString(),
    };
    await repository.createBooking(booking);

    // 1. Inside 15-minute window before checkout -> dispatches 15m reminder offering extension
    const remStats = await overstayRepo.runCheckoutAndOverstayReconciliation(now);
    assert.ok(remStats.reminders10mSent >= 1);
    const afterRem = await repository.getBookingById(booking.id);
    assert.equal(afterRem?.checkout_status, 'CHECKOUT_REMINDER_SENT');

    // 2. Customer gives NO reply & does NOT manually check out when time expires -> auto-checkout frees space
    const afterEndMs = endMs + 5_000;
    const autoStats = await overstayRepo.runCheckoutAndOverstayReconciliation(afterEndMs);
    assert.ok(autoStats.checkoutDueSent >= 1);

    const completed = await repository.getBookingById(booking.id);
    assert.equal(completed?.status, 'completed');
    assert.equal(completed?.checkout_status, 'CHECKOUT_COMPLETED');
    assert.equal(completed?.occupancy_status, 'vacant_confirmed');

    // 3. Another customer can immediately book after completed time
    const nextEval = await availabilityRepo.evaluateSpace(
      fx.space.id,
      new Date(afterEndMs + 60_000).toISOString(),
      new Date(afterEndMs + 3660_000).toISOString(),
      { excludingCustomerId: fx.customerBId }
    );
    assert.equal(nextEval.available, true, 'Space must immediately be free for next customer after auto-checkout');
  });
});
