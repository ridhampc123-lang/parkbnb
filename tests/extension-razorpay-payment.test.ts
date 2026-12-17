import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getLocalStore } from '../src/lib/store/marketplace-store';
import { repository } from '../src/lib/db/supabase-repository';
import { overstayRepo } from '../src/lib/overstay/overstay-repository';
import { Booking, ParkingSpace, Profile, ProviderProfile } from '../src/types/database';

function setupExtensionFixture() {
  const store = getLocalStore();
  const suffix = crypto.randomUUID().slice(0, 8);
  const ownerId = `ext-owner-${suffix}`;
  const customerId = `ext-cust-${suffix}`;
  const spaceId = `ext-spc-${suffix}`;

  const ownerProfile: Profile = {
    id: ownerId,
    customer_public_id: `PBN-C-EO${suffix.toUpperCase()}`,
    full_name: 'Owner Test',
    email: `owner-${suffix}@parkbnb.in`,
    phone: '9825012345',
    phone_verified: true,
    role: 'provider',
    status: 'active',
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };

  const custProfile: Profile = {
    id: customerId,
    customer_public_id: `PBN-C-EC${suffix.toUpperCase()}`,
    full_name: 'Driver Test',
    email: `driver-${suffix}@parkbnb.in`,
    phone: '9876512345',
    phone_verified: true,
    role: 'customer',
    status: 'active',
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };

  const providerProfile: ProviderProfile = {
    id: ownerId,
    owner_public_id: `PBN-O-EO${suffix.toUpperCase()}`,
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
    space_public_id: `PBN-S-ES${suffix.toUpperCase()}`,
    owner_public_id: providerProfile.owner_public_id,
    property_id: `ext-prop-${suffix}`,
    provider_id: ownerId,
    identifier: 'A-09',
    title: `Razorpay Ext Bay ${suffix}`,
    parking_type: 'covered',
    hourly_rate: 100,
    daily_rate: 600,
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
      id: `ext-prop-${suffix}`,
      provider_id: ownerId,
      title: 'Test Tower',
      property_type: 'residential',
      address_line1: 'SG Highway',
      area: 'Prahlad Nagar',
      city: 'Ahmedabad',
      postal_code: '380015',
      latitude: 23.012,
      longitude: 72.51,
      created_at: new Date().toISOString(),
    },
  };
  store.createSpace(space);

  const startMs = Date.now() - 30 * 60_000;
  const endMs = Date.now() + 30 * 60_000;
  const bookingId = `bk-ext-${suffix}`;

  const booking: Booking = {
    id: bookingId,
    booking_reference: `PKB-${suffix.toUpperCase()}`,
    booking_customer_reference: `PBN-REF-${suffix.toUpperCase()}`,
    customer_public_id: custProfile.customer_public_id,
    owner_public_id: providerProfile.owner_public_id,
    space_public_id: space.space_public_id,
    space_id: spaceId,
    customer_id: customerId,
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
    total_hours: 1,
    base_amount: 100,
    platform_fee: 15,
    tax_amount: 2.7,
    total_amount: 117.7,
    provider_payout_amount: 100,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };

  store.createBooking(booking);
  return { store, booking, customerId, endMs };
}

describe('Parking Extension Razorpay Gateway Enforcement & Signature Security', () => {
  const origKeyId = process.env.RAZORPAY_KEY_ID;
  const origKeySecret = process.env.RAZORPAY_KEY_SECRET;
  const origPublicKeyId = process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID;
  const origFetch = globalThis.fetch;

  beforeEach(() => {
    getLocalStore();
  });

  afterEach(() => {
    globalThis.fetch = origFetch;
    if (origKeyId === undefined) delete process.env.RAZORPAY_KEY_ID;
    else process.env.RAZORPAY_KEY_ID = origKeyId;

    if (origKeySecret === undefined) delete process.env.RAZORPAY_KEY_SECRET;
    else process.env.RAZORPAY_KEY_SECRET = origKeySecret;

    if (origPublicKeyId === undefined) delete process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID;
    else process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID = origPublicKeyId;
  });

  it('rejects customer extension initiation when requireGatewayOrder is set without Razorpay credentials', async () => {
    delete process.env.RAZORPAY_KEY_ID;
    delete process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID;
    delete process.env.RAZORPAY_KEY_SECRET;

    const { booking, customerId } = setupExtensionFixture();
    const res = await overstayRepo.initiateExtensionPayment({
      bookingId: booking.id,
      customerId,
      additionalMinutes: 30,
      requireGatewayOrder: true,
    });

    assert.equal(res.success, false);
    assert.equal(res.razorpayConfigured, false);
    assert.match(res.error || '', /Razorpay payment gateway credentials/i);
  });

  it('creates an authoritative Razorpay order with booking_extension notes and blocks confirmation without valid signature', async () => {
    const testSecret = 'rzp_test_secret_ext_123456';
    process.env.RAZORPAY_KEY_ID = 'rzp_test_key_ext';
    process.env.RAZORPAY_KEY_SECRET = testSecret;

    let capturedOrderPayload: Record<string, unknown> | null = null;
    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      const target = String(url);
      if (target.includes('/v1/payments/')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            id: target.split('/').pop(),
            order_id: 'order_rzp_live_987654',
            amount: capturedOrderPayload?.amount,
            currency: 'INR',
            status: 'captured',
            captured: true,
          }),
        } as Response;
      }
      capturedOrderPayload = JSON.parse(String(init?.body || '{}'));
      return {
        ok: true,
        status: 200,
        json: async () => ({
          id: 'order_rzp_live_987654',
          amount: capturedOrderPayload?.amount,
          currency: 'INR',
        }),
      } as Response;
    }) as typeof fetch;

    const { booking, customerId, endMs } = setupExtensionFixture();
    const initRes = await overstayRepo.initiateExtensionPayment({
      bookingId: booking.id,
      customerId,
      additionalMinutes: 60,
      requireGatewayOrder: true,
    });

    assert.equal(initRes.success, true);
    assert.equal(initRes.razorpayConfigured, true);
    assert.equal(initRes.razorpayOrderId, 'order_rzp_live_987654');
    assert.equal(initRes.keyId, 'rzp_test_key_ext');
    assert.ok(initRes.amountPaise && initRes.amountPaise > 0);
    assert.equal((capturedOrderPayload as any)?.notes?.payment_purpose, 'booking_extension');
    assert.equal((capturedOrderPayload as any)?.notes?.extension_id, initRes.extension?.id);

    // 1. Missing signature bypass attempt MUST be rejected
    const noSigRes = await overstayRepo.confirmExtensionPayment({
      extensionId: initRes.extension!.id,
      paymentId: 'pay_ext_fakebypass',
      orderId: initRes.razorpayOrderId,
      requireRazorpayVerification: true,
    });
    assert.equal(noSigRes.success, false);
    assert.match(noSigRes.error || '', /signature/i);
    assert.equal(new Date((await repository.getBookingById(booking.id))!.end_time).getTime(), endMs);

    // 2. Forged/wrong signature MUST be rejected and leave end_time intact
    const badSigRes = await overstayRepo.confirmExtensionPayment({
      extensionId: initRes.extension!.id,
      paymentId: 'pay_rzp_validformat1',
      orderId: initRes.razorpayOrderId,
      signature: '0'.repeat(64),
      requireRazorpayVerification: true,
    });
    assert.equal(badSigRes.success, false);
    assert.equal(new Date((await repository.getBookingById(booking.id))!.end_time).getTime(), endMs);

    // 3. Re-initiate after failure creates a retry extension without idempotency key collision, then valid HMAC confirms
    const retryRes = await overstayRepo.initiateExtensionPayment({
      bookingId: booking.id,
      customerId,
      additionalMinutes: 60,
      requireGatewayOrder: true,
    });
    assert.equal(retryRes.success, true);
    assert.ok(retryRes.extension);

    const paymentId = 'pay_rzp_ext_captured1';
    const orderId = retryRes.razorpayOrderId!;
    const validSig = crypto
      .createHmac('sha256', testSecret)
      .update(`${orderId}|${paymentId}`)
      .digest('hex');

    const okRes = await overstayRepo.confirmExtensionPayment({
      extensionId: retryRes.extension!.id,
      paymentId,
      orderId,
      signature: validSig,
      requireRazorpayVerification: true,
    });
    assert.equal(okRes.success, true);
    assert.equal(okRes.extension?.status, 'approved');
    assert.equal(new Date(okRes.booking!.end_time).getTime(), endMs + 60 * 60_000);
  });

  it('wires BookingDetailClient to Razorpay Checkout modal instead of fabricated payment IDs', () => {
    const root = path.resolve(process.cwd());
    const clientCode = fs.readFileSync(
      path.join(root, 'src/app/(customer)/account/bookings/[id]/booking-detail-client.tsx'),
      'utf8'
    );
    const actionsCode = fs.readFileSync(
      path.join(root, 'src/server/actions/overstay-actions.ts'),
      'utf8'
    );

    assert.doesNotMatch(clientCode, /pay_ext_/);
    assert.doesNotMatch(clientCode, /Complete & Verify Payment/);
    assert.match(clientCode, /loadRazorpayCheckoutScript/);
    assert.match(clientCode, /razorpay_payment_id/);
    assert.match(clientCode, /razorpay_signature/);
    assert.match(clientCode, /customerFailExtensionPaymentAction/);

    assert.match(actionsCode, /requireGatewayOrder:\s*true/);
    assert.match(actionsCode, /requireRazorpayVerification:\s*true/);
    assert.match(actionsCode, /getRazorpayServerCredentials/);

    const pageCode = fs.readFileSync(
      path.join(root, 'src/app/(customer)/account/bookings/[id]/page.tsx'),
      'utf8'
    );
    assert.match(pageCode, /overstayRepo\.getExtensionsForBooking/);
    assert.match(pageCode, /overstayRepo\.getBookingStatusHistory/);

    const realtimeCode = fs.readFileSync(
      path.join(root, 'src/app/api/realtime/booking/[id]/route.ts'),
      'utf8'
    );
    assert.match(realtimeCode, /overstayRepo\.getExtensionsForBooking/);
    assert.match(realtimeCode, /overstayRepo\.getBookingStatusHistory/);
  });

  it('reconciles a payment_pending extension when Razorpay order reports a captured payment', async () => {
    process.env.RAZORPAY_KEY_ID = 'rzp_test_key_rec';
    process.env.RAZORPAY_KEY_SECRET = 'rzp_test_secret_rec';

    let callCount = 0;
    globalThis.fetch = (async (url: string | URL | Request) => {
      callCount += 1;
      const target = String(url);
      if (target.endsWith('/v1/orders')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            id: 'order_rzp_pending_reconcile',
            amount: 4120,
            currency: 'INR',
          }),
        } as Response;
      }
      if (target.includes('/v1/orders/order_rzp_pending_reconcile/payments')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            items: [
              {
                id: 'pay_rzp_captured_late',
                order_id: 'order_rzp_pending_reconcile',
                status: 'captured',
                captured: true,
                amount: 4120,
                method: 'netbanking',
              },
            ],
          }),
        } as Response;
      }
      throw new Error(`Unexpected fetch URL in test: ${target}`);
    }) as typeof fetch;

    const { booking, customerId, endMs } = setupExtensionFixture();
    const initRes = await overstayRepo.initiateExtensionPayment({
      bookingId: booking.id,
      customerId,
      additionalMinutes: 30,
      requireGatewayOrder: true,
    });
    assert.equal(initRes.success, true);
    assert.equal(initRes.extension?.status, 'payment_pending');

    // Simulate reload reconciliation without prior client confirmation callback
    const list = await overstayRepo.getExtensionsForBooking(booking.id, {
      reconcilePending: true,
    });
    assert.ok(callCount >= 2);
    const reconciled = list.find((e) => e.id === initRes.extension!.id);
    assert.equal(reconciled?.status, 'approved');
    assert.equal(reconciled?.razorpay_payment_id, 'pay_rzp_captured_late');

    const updatedBooking = await repository.getBookingById(booking.id);
    assert.equal(updatedBooking?.checkout_status, 'EXTENDED');
    assert.equal(new Date(updatedBooking!.end_time).getTime(), endMs + 30 * 60_000);

    const history = await overstayRepo.getBookingStatusHistory(booking.id);
    assert.ok(history.some((h) => h.new_checkout_status === 'EXTENDED'));
  });
});
