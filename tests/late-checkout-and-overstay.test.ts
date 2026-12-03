import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import { getLocalStore } from '../src/lib/store/marketplace-store';
import { repository } from '../src/lib/db/supabase-repository';
import { availabilityRepo } from '../src/lib/availability/availability-repository';
import { overstayRepo } from '../src/lib/overstay/overstay-repository';
import { processRazorpayWebhookEvent } from '../src/lib/overstay/razorpay-webhook-processor';
import { Booking, ParkingSpace, Profile, ProviderProfile } from '../src/types/database';

function setupFixture() {
  const store = getLocalStore();
  const suffix = crypto.randomUUID().slice(0, 8);
  const ownerId = `owner-${suffix}`;
  const otherOwnerId = `other-owner-${suffix}`;
  const customerId = `cust-${suffix}`;
  const otherCustomerId = `other-cust-${suffix}`;
  const spaceId = `spc-${suffix}`;

  const ownerProfile: Profile = {
    id: ownerId,
    customer_public_id: `PBN-C-O${suffix.toUpperCase()}`,
    full_name: 'Rajesh Owner',
    email: `owner-${suffix}@parkbnb.in`,
    phone: '9825011111',
    phone_verified: true,
    role: 'provider',
    status: 'active',
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };

  const custProfile: Profile = {
    id: customerId,
    customer_public_id: `PBN-C-${suffix.toUpperCase()}`,
    full_name: 'Amit Driver',
    email: `cust-${suffix}@parkbnb.in`,
    phone: '9876511111',
    phone_verified: true,
    role: 'customer',
    status: 'active',
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };

  const providerProfile: ProviderProfile = {
    id: ownerId,
    owner_public_id: `PBN-O-${suffix.toUpperCase()}`,
    provider_type: 'individual_residential',
    verification_status: 'approved',
    overstay_grace_minutes: 10,
    overstay_hourly_multiplier: 1.5,
    allow_extensions: true,
    immediate_overstay_alerts: true,
    allow_new_booking_on_unconfirmed_departure: false,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };

  store.createProfile(ownerProfile);
  store.createProfile(custProfile);
  store.saveProviderProfile(providerProfile);

  const space: ParkingSpace = {
    id: spaceId,
    space_public_id: `PBN-S-${suffix.toUpperCase()}`,
    owner_public_id: providerProfile.owner_public_id,
    property_id: `prop-${suffix}`,
    provider_id: ownerId,
    identifier: 'B-12',
    title: `Overstay Test Bay ${suffix}`,
    parking_type: 'covered',
    hourly_rate: 80,
    daily_rate: 500,
    min_duration_hours: 1,
    max_duration_hours: 720,
    security_features: ['cctv'],
    has_ev_charging: false,
    vehicle_types: ['car_sedan', 'car_suv'],
    status: 'approved',
    is_active: true,
    availability_status: 'open',
    availability_schedule_mode: 'every_day',
    availability_timezone: 'Asia/Kolkata',
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    property: {
      id: `prop-${suffix}`,
      provider_id: ownerId,
      title: 'Shivalik Tower',
      property_type: 'residential',
      address_line1: '100 Ft Road',
      area: 'Prahlad Nagar',
      city: 'Ahmedabad',
      postal_code: '380015',
      latitude: 23.012,
      longitude: 72.51,
      created_at: new Date().toISOString(),
    },
  };
  store.createSpace(space);

  const createBooking = (startMs: number, endMs: number, overrides: Partial<Booking> = {}): Booking => {
    const bId = overrides.id || `bk-${crypto.randomUUID().slice(0, 8)}`;
    const b: Booking = {
      id: bId,
      booking_reference: `PKB-${bId.slice(-6).toUpperCase()}`,
      booking_customer_reference: `PBN-REF-${bId.slice(-6).toUpperCase()}`,
      customer_public_id: custProfile.customer_public_id,
      owner_public_id: providerProfile.owner_public_id,
      space_public_id: space.space_public_id,
      space_id: spaceId,
      customer_id: overrides.customer_id || customerId,
      provider_id: ownerId,
      vehicle_id: `veh-${suffix}`,
      start_time: new Date(startMs).toISOString(),
      end_time: new Date(endMs).toISOString(),
      scheduled_start_at: new Date(startMs).toISOString(),
      scheduled_end_at: new Date(endMs).toISOString(),
      status: 'active',
      checkout_status: 'CHECKED_IN',
      occupancy_status: 'occupied',
      customer_response_status: 'none',
      total_hours: 2,
      base_amount: 160,
      platform_fee: 24,
      tax_amount: 4.32,
      total_amount: 188.32,
      provider_payout_amount: 160,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      ...overrides,
    };
    return store.createBooking(b);
  };

  return { store, ownerId, otherOwnerId, customerId, otherCustomerId, spaceId, space, createBooking };
}

describe('ParkBnB Late Checkout, Overstay Management & Automated Availability Protection (22 Scenarios)', () => {
  beforeEach(() => {
    getLocalStore();
  });

  it('1 & 10. Customer leaves before checkout & owner confirms vehicle departed remotely -> vacancy confirmed & slot available', async () => {
    const f = setupFixture();
    const now = Date.now();
    const bk = f.createBooking(now - 60 * 60_000, now + 60 * 60_000);

    // Owner confirms vehicle left remotely without QR scan
    const res = await overstayRepo.confirmOccupancyRemotely({
      bookingId: bk.id,
      actorId: f.ownerId,
      actorRole: 'provider',
      action: 'vehicle_left',
      notes: 'Confirmed exit via society intercom',
    });

    assert.equal(res.success, true);
    assert.equal(res.booking?.status, 'completed');
    assert.equal(res.booking?.checkout_status, 'CHECKOUT_COMPLETED');
    assert.equal(res.booking?.occupancy_status, 'vacant_confirmed');
    assert.ok(res.booking?.departure_confirmed_at);

    // Future slot is now bookable
    const nextEval = await availabilityRepo.evaluateSpace(
      f.spaceId,
      new Date(now + 10 * 60_000).toISOString(),
      new Date(now + 130 * 60_000).toISOString()
    );
    assert.equal(nextEval.available, true);
  });

  it('2. Customer responds I AM LEAVING 10 minutes before checkout -> marks CHECKOUT_EXPECTED & keeps space protected', async () => {
    const f = setupFixture();
    const now = Date.now();
    const endMs = now + 8 * 60_000;
    const bk = f.createBooking(now - 112 * 60_000, endMs);

    const recon = await overstayRepo.runCheckoutAndOverstayReconciliation(now);
    assert.ok(recon.reminders10mSent >= 1);

    const resp = await overstayRepo.submitCustomerCheckoutResponse({
      bookingId: bk.id,
      customerId: f.customerId,
      response: 'leaving',
    });
    assert.equal(resp.success, true);
    assert.equal(resp.booking?.checkout_status, 'CHECKOUT_EXPECTED');
    assert.equal(resp.booking?.customer_response_status, 'leaving');
    // Vehicle has not physically left yet
    assert.notEqual(resp.booking?.occupancy_status, 'vacant_confirmed');
  });

  it('3, 4 & 15. No response to reminder & grace period triggers OVERDUE_UNCONFIRMED once cleanly across duplicate cron runs', async () => {
    const f = setupFixture();
    const endMs = Date.now() - 12 * 60_000; // Ended 12 minutes ago (grace was 10m)
    const startMs = endMs - 120 * 60_000;
    const bk = f.createBooking(startMs, endMs);

    // Step 1: Simulate run at exact checkout time -> grace period starts & notification sent
    const dueStats = await overstayRepo.runCheckoutAndOverstayReconciliation(endMs + 1000);
    assert.ok(dueStats.checkoutDueSent >= 1);

    // Step 2: Run after grace period expired -> marks OVERDUE_UNCONFIRMED and alerts owner
    const overdueStats = await overstayRepo.runCheckoutAndOverstayReconciliation(endMs + 11 * 60_000);
    assert.ok(overdueStats.markedOverdue >= 1);

    const updated = await repository.getBookingById(bk.id);
    assert.equal(updated?.checkout_status, 'OVERDUE_UNCONFIRMED');
    assert.equal(updated?.occupancy_status, 'departure_unconfirmed');

    // Duplicate cron run at same overdue timestamp MUST NOT duplicate overdue notifications
    const ownerNotifsBefore = f.store.getNotificationEventsForBooking(bk.id).filter((n) => n.recipient_id === f.ownerId).length;
    await overstayRepo.runCheckoutAndOverstayReconciliation(endMs + 12 * 60_000);
    const ownerNotifsAfter = f.store.getNotificationEventsForBooking(bk.id).filter((n) => n.recipient_id === f.ownerId).length;
    assert.equal(ownerNotifsAfter, ownerNotifsBefore);
  });

  it('5 & 7. Customer requests +30m / custom extension before checkout & payment succeeds -> extends end_time & notifies both parties', async () => {
    const f = setupFixture();
    const now = Date.now();
    const endMs = now + 20 * 60_000;
    const bk = f.createBooking(now - 100 * 60_000, endMs);

    const quote = await overstayRepo.evaluateExtensionEligibility({
      bookingId: bk.id,
      customerId: f.customerId,
      additionalMinutes: 45,
    });
    assert.equal(quote.eligible, true);
    assert.ok(quote.pricing && quote.pricing.totalAmount > 0);

    const initRes = await overstayRepo.initiateExtensionPayment({
      bookingId: bk.id,
      customerId: f.customerId,
      additionalMinutes: 45,
      idempotencyKey: `ext-test-${bk.id}`,
    });
    assert.equal(initRes.success, true);
    assert.ok(initRes.extension);

    const payRes = await overstayRepo.confirmExtensionPayment({
      extensionId: initRes.extension!.id,
      paymentId: 'pay_ext_test_1',
      orderId: initRes.razorpayOrderId,
    });
    assert.equal(payRes.success, true);
    assert.equal(payRes.booking?.checkout_status, 'EXTENDED');
    assert.equal(new Date(payRes.booking!.end_time).getTime(), endMs + 45 * 60_000);

    const notifs = f.store.getNotificationEventsForBooking(bk.id);
    assert.ok(notifs.some((n) => n.recipient_id === f.customerId && n.event_type === 'EXTENSION_CONFIRMED'));
    assert.ok(notifs.some((n) => n.recipient_id === f.ownerId && n.event_type === 'EXTENSION_PAYMENT_CONFIRMED'));
  });

  it('6 & 8. Extension after checkout applies multiplier; failed payment keeps booking end_time untouched', async () => {
    const f = setupFixture();
    const endMs = Date.now() - 5 * 60_000; // Currently inside grace period (after checkout)
    const bk = f.createBooking(endMs - 60 * 60_000, endMs);

    const initRes = await overstayRepo.initiateExtensionPayment({
      bookingId: bk.id,
      customerId: f.customerId,
      additionalMinutes: 60,
      idempotencyKey: `ext-fail-${bk.id}`,
    });
    assert.equal(initRes.success, true);
    // 1.5x overstay rate applied after checkout deadline (80 * 1.5 = 120 base)
    assert.equal(initRes.pricing?.baseAmount, 120);

    await overstayRepo.failExtensionPayment({
      extensionId: initRes.extension!.id,
      reason: 'Insufficient bank balance',
    });

    const reloaded = await repository.getBookingById(bk.id);
    assert.equal(new Date(reloaded!.end_time).getTime(), endMs); // NEVER mutated end_time on payment failure
    const failedExt = f.store.getBookingExtensionById(initRes.extension!.id);
    assert.equal(failedExt?.status, 'payment_failed');
  });

  it('9. Extension is blocked cleanly when another confirmed booking exists immediately afterward', async () => {
    const f = setupFixture();
    const now = Date.now();
    const endMs = now + 30 * 60_000;
    const bk = f.createBooking(now - 60 * 60_000, endMs);

    // Next driver has a confirmed booking immediately after endMs
    f.createBooking(endMs, endMs + 120 * 60_000, {
      id: `next-${crypto.randomUUID().slice(0, 8)}`,
      customer_id: f.otherCustomerId,
      status: 'confirmed',
      checkout_status: 'CONFIRMED',
      occupancy_status: 'reserved',
    });

    const quote = await overstayRepo.evaluateExtensionEligibility({
      bookingId: bk.id,
      customerId: f.customerId,
      additionalMinutes: 30,
    });
    assert.equal(quote.eligible, false);
    assert.ok(quote.reason?.toLowerCase().includes('another driver'));
  });

  it('11, 13 & 14. Owner confirms vehicle still parked -> OVERSTAY_CONFIRMED blocks conflicting new bookings across future dates', async () => {
    const f = setupFixture();
    const endMs = Date.now() - 15 * 60_000;
    const bk = f.createBooking(endMs - 120 * 60_000, endMs);

    const overRes = await overstayRepo.confirmOccupancyRemotely({
      bookingId: bk.id,
      actorId: f.ownerId,
      actorRole: 'provider',
      action: 'still_parked',
      notes: 'Blue sedan still occupying Bay B-12',
    });

    assert.equal(overRes.success, true);
    assert.equal(overRes.booking?.checkout_status, 'OVERSTAY_CONFIRMED');
    assert.equal(overRes.booking?.occupancy_status, 'overstay_confirmed');

    // Another customer tries to book starting 1 hour later -> strictly BLOCKED
    const newHold = await repository.createHold(
      f.spaceId,
      f.otherCustomerId,
      new Date(Date.now() + 60 * 60_000).toISOString(),
      new Date(Date.now() + 180 * 60_000).toISOString(),
      10
    );
    assert.equal(newHold, null);
  });

  it('12. Customer declares departure (I HAVE LEFT) without owner confirmation -> blocked by default policy, allowed only with explicit acknowledged opt-in', async () => {
    const f = setupFixture();
    const endMs = Date.now() - 5 * 60_000;
    const bk = f.createBooking(endMs - 60 * 60_000, endMs);

    const decl = await overstayRepo.submitCustomerCheckoutResponse({
      bookingId: bk.id,
      customerId: f.customerId,
      response: 'left',
    });
    assert.equal(decl.success, true);
    assert.equal(decl.booking?.checkout_status, 'DEPARTURE_DECLARED');
    assert.equal(decl.booking?.occupancy_status, 'departure_declared');

    const slotStart = new Date(Date.now() + 30 * 60_000).toISOString();
    const slotEnd = new Date(Date.now() + 90 * 60_000).toISOString();

    // Default strict policy protects space until owner confirms
    const defaultEval = await availabilityRepo.evaluateSpace(f.spaceId, slotStart, slotEnd);
    assert.equal(defaultEval.available, false);
    assert.equal(defaultEval.reasonCode, 'UNCONFIRMED_DEPARTURE');

    // Owner explicitly opts into risk-acknowledged policy
    const policyRes = await overstayRepo.updateOwnerOverstayPolicy({
      providerId: f.ownerId,
      actorId: f.ownerId,
      actorRole: 'provider',
      policy: {
        allow_new_booking_on_unconfirmed_departure: true,
        overstay_policy_acknowledged_at: new Date().toISOString(),
      },
    });
    assert.equal(policyRes.success, true);

    const optInEval = await availabilityRepo.evaluateSpace(f.spaceId, slotStart, slotEnd);
    assert.equal(optInEval.available, true);
  });

  it('16. Duplicate payment webhook arrives for booking extension -> idempotent single extension & single ledger charge', async () => {
    const f = setupFixture();
    const now = Date.now();
    const endMs = now + 60 * 60_000;
    const bk = f.createBooking(now - 60 * 60_000, endMs);

    const initRes = await overstayRepo.initiateExtensionPayment({
      bookingId: bk.id,
      customerId: f.customerId,
      additionalMinutes: 30,
      idempotencyKey: `ext-webhook-${bk.id}`,
    });
    const extId = initRes.extension!.id;
    const ledgerCountBefore = f.store.getLedgerEntries().filter((l) => l.booking_id === bk.id).length;

    const webhookPayload = {
      id: `evt_dup_${extId}`,
      event: 'payment.captured',
      payload: {
        payment: {
          entity: {
            id: `pay_wh_${extId}`,
            order_id: initRes.razorpayOrderId,
            notes: {
              payment_purpose: 'booking_extension',
              extension_id: extId,
            },
          },
        },
      },
    };

    const first = await processRazorpayWebhookEvent(webhookPayload);
    const second = await processRazorpayWebhookEvent(webhookPayload);

    assert.equal(first.status, 'extension_confirmed');
    assert.equal(second.duplicate, true);

    const finalBooking = await repository.getBookingById(bk.id);
    assert.equal(new Date(finalBooking!.end_time).getTime(), endMs + 30 * 60_000);

    const ledgerCountAfter = f.store.getLedgerEntries().filter((l) => l.booking_id === bk.id).length;
    assert.equal(ledgerCountAfter - ledgerCountBefore, 3); // Exactly 1 customer payment + 1 platform commission + 1 provider payable
  });

  it('17. External FCM push provider failure is logged honestly as failed and retried cleanly', async () => {
    const f = setupFixture();
    await f.store.upsertNotificationDevice({
      id: 'dev-fail-test',
      user_id: f.customerId,
      fcm_token: 'fcm_test_token_1234567890_retry',
      platform: 'web',
      is_active: true,
      last_seen_at: new Date().toISOString(),
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });

    const failingPushTransport = async () => ({
      ok: false,
      statusCode: 503,
      errorCode: 'UNAVAILABLE',
      errorMessage: 'FCM HTTP v1 503 Service Unavailable',
      isInvalidToken: false,
    });

    const dispatchRes = await overstayRepo.dispatchNotification({
      bookingId: null,
      recipientId: f.customerId,
      recipientRole: 'customer',
      channel: 'push',
      eventType: 'TEST_REMINDER_PUSH',
      title: 'Test Push Delivery',
      message: 'Checkout notice body',
      idempotencyKey: `fail-push-${f.customerId}`,
      pushTransport: failingPushTransport,
    });

    assert.equal(dispatchRes.event.delivery_status, 'failed');
    assert.ok(dispatchRes.event.last_error?.includes('FCM push delivery failed'));

    // Retry with working FCM provider
    const retryRes = await overstayRepo.retryFailedNotifications(async () => ({
      ok: true,
      statusCode: 200,
      providerMessageId: 'projects/parkxora/messages/msg-retry-ok',
      isInvalidToken: false,
    }));
    assert.ok(retryRes.succeeded >= 1);
  });

  it('18 & 19. Closing availability preserves confirmed bookings & concurrent reservations permit strictly 1 winner', async () => {
    const f = setupFixture();
    const futureStart = Date.now() + 24 * 60 * 60_000;
    const futureEnd = futureStart + 120 * 60_000;
    const confirmedBk = f.createBooking(futureStart, futureEnd, {
      status: 'confirmed',
      checkout_status: 'CONFIRMED',
      occupancy_status: 'reserved',
    });

    const closeRes = await availabilityRepo.setListingAvailabilityStatus({
      spaceId: f.spaceId,
      actorId: f.ownerId,
      actorRole: 'owner',
      availabilityStatus: 'closed',
      reason: 'Temporary maintenance',
    });
    assert.equal(closeRes.success, true);
    assert.equal((await repository.getBookingById(confirmedBk.id))?.status, 'confirmed');

    // Reopen and verify concurrent hold race
    await availabilityRepo.setListingAvailabilityStatus({
      spaceId: f.spaceId,
      actorId: f.ownerId,
      actorRole: 'owner',
      availabilityStatus: 'open',
    });

    const raceStart = new Date(futureStart + 4 * 60 * 60_000).toISOString();
    const raceEnd = new Date(futureStart + 6 * 60 * 60_000).toISOString();
    const [h1, h2] = await Promise.all([
      repository.createHold(f.spaceId, f.customerId, raceStart, raceEnd, 10),
      repository.createHold(f.spaceId, f.otherCustomerId, raceStart, raceEnd, 10),
    ]);
    assert.equal([h1, h2].filter(Boolean).length, 1);
  });

  it('20, 21 & 22. RBAC cross-customer / cross-owner rejection & Admin audited dispute resolution', async () => {
    const f = setupFixture();
    const endMs = Date.now() - 20 * 60_000;
    const bk = f.createBooking(endMs - 90 * 60_000, endMs, {
      status: 'disputed',
      checkout_status: 'DISPUTED',
      occupancy_status: 'overstay_confirmed',
    });

    // 20. Another customer cannot access/respond or extend
    const hijackCust = await overstayRepo.submitCustomerCheckoutResponse({
      bookingId: bk.id,
      customerId: f.otherCustomerId,
      response: 'left',
    });
    assert.equal(hijackCust.success, false);

    // 21. Another owner cannot remotely mark vacant
    const hijackOwner = await overstayRepo.confirmOccupancyRemotely({
      bookingId: bk.id,
      actorId: f.otherOwnerId,
      actorRole: 'provider',
      action: 'vehicle_left',
    });
    assert.equal(hijackOwner.success, false);

    // 22. Admin resolves dispute with mandatory reason & evidence; full history preserved
    const missingReason = await overstayRepo.adminResolveBookingLifecycle({
      bookingId: bk.id,
      adminId: 'admin-1',
      adminEmail: 'ops@parkbnb.in',
      newCheckoutStatus: 'CHECKOUT_COMPLETED',
      newOccupancyStatus: 'vacant_confirmed',
      reason: 'ok',
    });
    assert.equal(missingReason.success, false);

    const adminRes = await overstayRepo.adminResolveBookingLifecycle({
      bookingId: bk.id,
      adminId: 'admin-1',
      adminEmail: 'ops@parkbnb.in',
      newCheckoutStatus: 'CHECKOUT_COMPLETED',
      newOccupancyStatus: 'vacant_confirmed',
      reason: 'Gate log verified departure at 14:25 IST',
      evidenceNote: 'Guard log entry #441',
    });
    assert.equal(adminRes.success, true);
    assert.equal(adminRes.booking?.checkout_status, 'CHECKOUT_COMPLETED');
    assert.equal(adminRes.booking?.occupancy_status, 'vacant_confirmed');

    const history = f.store.getBookingStatusHistory(bk.id);
    assert.ok(history.some((h) => h.actor_role === 'admin' && h.new_checkout_status === 'CHECKOUT_COMPLETED'));

    const confirmations = f.store.getOccupancyConfirmations(bk.id);
    assert.ok(confirmations.some((c) => c.signal_source === 'admin_override' && c.signal_state === 'vacant'));
  });
});
