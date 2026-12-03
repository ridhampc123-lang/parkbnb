import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import {
  assertValidBookingStateTransition,
  assertValidCancellationStatusTransition,
  assertValidRefundStatusTransition,
  calculateRefundEligibility,
} from '../src/lib/cancellation/state-machine';
import {
  verifyRazorpayPaymentSignature,
  verifyRazorpayWebhookSignature,
  createRazorpayRefund,
} from '../src/lib/cancellation/razorpay-gateway';
import { cancellationRepo } from '../src/lib/cancellation/cancellation-repository';
import { repository } from '../src/lib/db/supabase-repository';
import { getLocalStore } from '../src/lib/store/marketplace-store';
import { processRazorpayWebhookEvent } from '../src/lib/overstay/razorpay-webhook-processor';
import { Booking, ParkingSpace, Profile, ProviderProfile } from '../src/types/database';

function seedFixtureBooking(suffix: string, overrides?: Partial<Booking>) {
  const store = getLocalStore();
  const customerId = crypto.randomUUID();
  const ownerId = crypto.randomUUID();
  const spaceId = crypto.randomUUID();
  const propertyId = crypto.randomUUID();
  const vehicleId = crypto.randomUUID();
  const bookingId = crypto.randomUUID();

  const customer: Profile = {
    id: customerId,
    customer_public_id: `PBN-C-${suffix.toUpperCase()}`,
    full_name: `Test Driver ${suffix}`,
    email: `driver_${suffix}@test.parkbnb.in`,
    phone: '9876543210',
    phone_verified: true,
    role: 'customer',
    status: 'active',
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };

  const ownerProfile: Profile = {
    id: ownerId,
    full_name: `Test Owner ${suffix}`,
    email: `owner_${suffix}@test.parkbnb.in`,
    phone: '9876543211',
    phone_verified: true,
    role: 'provider',
    status: 'active',
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };

  const provider: ProviderProfile = {
    id: ownerId,
    owner_public_id: `PBN-O-${suffix.toUpperCase()}`,
    provider_type: 'individual_residential',
    business_name: `Test Parking ${suffix}`,
    verification_status: 'approved',
    booking_restriction_status: 'none',
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };

  const space: ParkingSpace = {
    id: spaceId,
    space_public_id: `PBN-S-${suffix.toUpperCase()}`,
    property_id: propertyId,
    provider_id: ownerId,
    owner_public_id: provider.owner_public_id,
    identifier: `BAY-${suffix}`,
    title: `Covered Bay ${suffix}`,
    parking_type: 'covered',
    hourly_rate: 100,
    min_duration_hours: 1,
    max_duration_hours: 24,
    security_features: ['cctv'],
    has_ev_charging: false,
    status: 'approved',
    is_active: true,
    availability_status: 'open',
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };

  const booking: Booking = {
    id: bookingId,
    booking_reference: `PKB-TEST-${suffix.toUpperCase()}`,
    booking_customer_reference: `PBN-REF-${suffix.toUpperCase()}`,
    customer_display_name: `Test ${suffix[0]}.`,
    customer_public_id: customer.customer_public_id,
    owner_public_id: provider.owner_public_id,
    space_public_id: space.space_public_id,
    space_id: spaceId,
    customer_id: customerId,
    provider_id: ownerId,
    vehicle_id: vehicleId,
    start_time: new Date(Date.now() + 3600_000).toISOString(),
    end_time: new Date(Date.now() + 3 * 3600_000).toISOString(),
    status: 'confirmed',
    booking_state: 'confirmed',
    payment_status: 'captured',
    cancellation_status: null,
    refund_status: 'not_applicable',
    captured_amount: 236,
    refunded_amount: 0,
    total_hours: 2,
    base_amount: 200,
    platform_fee: 30,
    tax_amount: 6,
    total_amount: 236,
    provider_payout_amount: 200,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    space,
    ...overrides,
  };

  store.createProfile(customer);
  store.createProfile(ownerProfile);
  store.saveProviderProfile(provider);
  store.createSpace(space);
  store.createBooking(booking);

  return { customer, ownerProfile, provider, space, booking };
}

describe('ParkBnB Complete Cancellation, Refund & Booking Protection System', () => {
  test('1. State Machine enforces valid transitions and rejects invalid ones', () => {
    assert.doesNotThrow(() => assertValidBookingStateTransition('pending_payment', 'confirmed'));
    assert.doesNotThrow(() => assertValidBookingStateTransition('confirmed', 'cancellation_requested'));
    assert.throws(() => assertValidBookingStateTransition('cancelled', 'confirmed'), /INVALID_BOOKING_TRANSITION/);

    assert.doesNotThrow(() => assertValidCancellationStatusTransition('submitted', 'under_review'));
    assert.doesNotThrow(() => assertValidCancellationStatusTransition('under_review', 'approved'));
    assert.throws(() => assertValidCancellationStatusTransition('rejected', 'approved'), /INVALID_CANCELLATION_TRANSITION/);

    assert.doesNotThrow(() => assertValidRefundStatusTransition('approved', 'processing'));
    assert.doesNotThrow(() => assertValidRefundStatusTransition('failed', 'retry_pending'));
    assert.throws(() => assertValidRefundStatusTransition('completed', 'failed'), /INVALID_REFUND_TRANSITION/);
  });

  test('2. Policy acceptance is versioned, persisted, and strictly required before payment confirmation', async () => {
    const { customer, booking } = seedFixtureBooking('pol1', {
      status: 'hold_pending',
      booking_state: 'pending_payment',
      payment_status: 'pending',
      captured_amount: 0,
    });

    const beforeAcceptance = await cancellationRepo.getPolicyAcceptanceForBooking(booking.id, customer.id);
    assert.equal(beforeAcceptance, null);

    const rejectedAttempt = await cancellationRepo.recordPolicyAcceptance({
      bookingId: booking.id,
      userId: customer.id,
      accepted: false,
    });
    assert.equal(rejectedAttempt.success, false);

    const activePolicy = await cancellationRepo.getActivePolicy('standard_parking');
    const accepted = await cancellationRepo.recordPolicyAcceptance({
      bookingId: booking.id,
      userId: customer.id,
      policyId: activePolicy.id,
      policyVersion: activePolicy.policy_version,
      accepted: true,
      checkoutSessionRef: booking.booking_reference,
    });

    assert.equal(accepted.success, true);
    assert.equal(accepted.acceptance?.policy_version, activePolicy.policy_version);

    const stored = await cancellationRepo.getPolicyAcceptanceForBooking(booking.id, customer.id);
    assert.ok(stored);
    assert.equal(stored.accepted, true);
    assert.equal(stored.policy_version, activePolicy.policy_version);
  });

  test('3. Customer cancellation request never auto-cancels or auto-refunds, and cross-user access is blocked', async () => {
    const { customer, booking } = seedFixtureBooking('cust1');
    const intruderId = crypto.randomUUID();

    const unauthorized = await cancellationRepo.submitCancellationRequest({
      bookingId: booking.id,
      actorUserId: intruderId,
      requesterRole: 'customer',
      requestType: 'customer_request',
      reason: 'Trying to cancel another customer booking',
    });
    assert.equal(unauthorized.success, false);
    assert.match(unauthorized.error || '', /Forbidden/i);

    const submitted = await cancellationRepo.submitCancellationRequest({
      bookingId: booking.id,
      actorUserId: customer.id,
      requesterRole: 'customer',
      requestType: 'customer_request',
      reason: 'Medical emergency',
      description: 'Hospitalization documented',
    });
    assert.equal(submitted.success, true);
    assert.equal(submitted.request?.status, 'submitted');

    // Booking must remain confirmed (NOT cancelled) and zero refunds created automatically
    const afterBooking = await repository.getBookingById(booking.id);
    assert.equal(afterBooking?.status, 'confirmed');
    assert.equal(afterBooking?.booking_state, 'cancellation_requested');
    const refunds = await cancellationRepo.getRefunds({ bookingId: booking.id });
    assert.equal(refunds.length, 0);

    // Duplicate open request on same booking is rejected
    const duplicateReq = await cancellationRepo.submitCancellationRequest({
      bookingId: booking.id,
      actorUserId: customer.id,
      requesterRole: 'customer',
      requestType: 'customer_request',
      reason: 'Second attempt',
    });
    assert.equal(duplicateReq.success, false);

    // Customer can withdraw own request cleanly
    const withdrawn = await cancellationRepo.withdrawCustomerCancellationRequest({
      requestId: submitted.request!.id,
      customerId: customer.id,
    });
    assert.equal(withdrawn.success, true);
    assert.equal(withdrawn.request?.status, 'cancelled_by_customer');
  });

  test('4. Owner unavailability workflow prevents direct cancellation & tracks owner violations', async () => {
    const { ownerProfile, booking } = seedFixtureBooking('own1');
    const otherOwnerId = crypto.randomUUID();

    // Unrelated owner cannot report unavailability
    const crossOwner = await cancellationRepo.submitCancellationRequest({
      bookingId: booking.id,
      actorUserId: otherOwnerId,
      requesterRole: 'provider',
      requestType: 'owner_unavailable',
      reason: 'Cross-owner tamper attempt',
    });
    assert.equal(crossOwner.success, false);

    // Valid owner unavailability report
    const reported = await cancellationRepo.submitCancellationRequest({
      bookingId: booking.id,
      actorUserId: ownerProfile.id,
      requesterRole: 'provider',
      requestType: 'owner_unavailable',
      reason: 'Emergency water pipe burst in bay',
      description: 'Society plumber shut off parking access.',
    });
    assert.equal(reported.success, true);
    assert.equal(reported.request?.request_type, 'owner_unavailable');
    assert.equal(reported.request?.status, 'submitted');

    // Booking is NOT directly cancelled by owner
    const stillConfirmed = await repository.getBookingById(booking.id);
    assert.equal(stillConfirmed?.status, 'confirmed');

    // Eligibility recommends 100% full refund for owner_unavailable
    const eligibility = calculateRefundEligibility({
      booking: stillConfirmed!,
      requestType: 'owner_unavailable',
    });
    assert.equal(eligibility.recommendedMode, 'full');
    assert.equal(eligibility.recommendedAmount, 236);

    // Owner stats reflect report
    const stats = await cancellationRepo.getOwnerCancellationStats(ownerProfile.id);
    assert.ok(stats.totalOwnerReports >= 1);
  });

  test('5. Admin approval triggers Razorpay Refund API, never fabricates success on failure, and settles on provider confirmation', async () => {
    const adminId = crypto.randomUUID();
    const { ownerProfile, booking } = seedFixtureBooking('adm1');

    // Record captured payment transaction
    await cancellationRepo.recordCapturedPaymentTransaction({
      bookingId: booking.id,
      razorpayOrderId: 'order_adm1',
      razorpayPaymentId: 'pay_adm1_captured',
      razorpaySignature: 'sig_adm1',
      amount: 236,
    });

    const ownerReq = await cancellationRepo.submitCancellationRequest({
      bookingId: booking.id,
      actorUserId: ownerProfile.id,
      requesterRole: 'provider',
      requestType: 'owner_unavailable',
      reason: 'Gate access blocked',
    });
    assert.equal(ownerReq.success, true);

    // Over-refund attempt (> captured amount) must be rejected
    const overRefund = await cancellationRepo.approveCancellationAndRefund({
      requestId: ownerReq.request!.id,
      adminId,
      adminEmail: 'admin@parkbnb.in',
      decisionReason: 'Over-refund validation test',
      refundMode: 'partial',
      partialAmount: 500,
    });
    assert.equal(overRefund.success, false);
    assert.match(overRefund.error || '', /exceeds remaining eligible/i);

    // Simulate Razorpay API failure (no credentials configured) -> must NOT mark completed!
    const oldKeyId = process.env.RAZORPAY_KEY_ID;
    const oldNextKey = process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID;
    const oldSecret = process.env.RAZORPAY_KEY_SECRET;
    delete process.env.RAZORPAY_KEY_ID;
    delete process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID;
    delete process.env.RAZORPAY_KEY_SECRET;

    const approvalNoCreds = await cancellationRepo.approveCancellationAndRefund({
      requestId: ownerReq.request!.id,
      adminId,
      adminEmail: 'admin@parkbnb.in',
      decisionReason: 'Verified owner unavailable — issuing full refund',
      refundMode: 'full',
    });
    assert.equal(approvalNoCreds.success, true);
    assert.ok(approvalNoCreds.refund);
    assert.notEqual(approvalNoCreds.refund!.status, 'completed');
    assert.equal(approvalNoCreds.refund!.status, 'retry_pending');

    // Now configure test Razorpay credentials and mock fetch to simulate provider returning processed refund
    process.env.RAZORPAY_KEY_ID = 'rzp_test_12345';
    process.env.RAZORPAY_KEY_SECRET = 'rzp_secret_12345';

    const mockFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          id: 'rfnd_verified_001',
          entity: 'refund',
          amount: 23600,
          currency: 'INR',
          payment_id: 'pay_adm1_captured',
          status: 'processed',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );

    const retried = await cancellationRepo.retryFailedRefund({
      refundId: approvalNoCreds.refund!.id,
      adminId,
      adminEmail: 'admin@parkbnb.in',
      fetchFn: mockFetch,
    });
    assert.equal(retried.success, true);
    assert.equal(retried.refund?.status, 'completed');
    assert.equal(retried.refund?.provider_refund_id, 'rfnd_verified_001');

    const finalBooking = await repository.getBookingById(booking.id);
    assert.equal(finalBooking?.booking_state, 'cancelled');
    assert.equal(finalBooking?.payment_status, 'refunded');
    assert.equal(finalBooking?.refund_status, 'completed');

    // Audit trail recorded
    const audits = await cancellationRepo.getCancellationAuditLogs(booking.id);
    assert.ok(audits.some((a) => a.action === 'CANCELLATION_APPROVED'));
    const refundAudits = await cancellationRepo.getRefundAuditLogs(approvalNoCreds.refund!.id);
    assert.ok(refundAudits.some((a) => a.action === 'PROVIDER_REFUND_CONFIRMED'));

    // Restore env
    process.env.RAZORPAY_KEY_ID = oldKeyId;
    process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID = oldNextKey;
    process.env.RAZORPAY_KEY_SECRET = oldSecret;
  });

  test('6. Payment signature verification, webhook signature rejection, duplicate webhook & duplicate payment safety', async () => {
    const secret = 'whsec_test_99999';
    const rawBody = JSON.stringify({ id: 'evt_test_001', event: 'refund.processed' });
    const validSig = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');

    assert.equal(
      verifyRazorpayWebhookSignature({ rawBody, signature: 'invalid_sig', secretOverride: secret }).valid,
      false
    );
    assert.equal(
      verifyRazorpayWebhookSignature({ rawBody, signature: null, secretOverride: secret }).valid,
      false
    );
    assert.equal(
      verifyRazorpayWebhookSignature({ rawBody, signature: validSig, secretOverride: secret }).valid,
      true
    );

    const paySecret = 'rzp_pay_secret';
    const paySig = crypto.createHmac('sha256', paySecret).update('order_x|pay_y').digest('hex');
    assert.equal(
      verifyRazorpayPaymentSignature({
        orderId: 'order_x',
        paymentId: 'pay_y',
        signature: paySig,
        secretOverride: paySecret,
      }).valid,
      true
    );
    assert.equal(
      verifyRazorpayPaymentSignature({
        orderId: 'order_x',
        paymentId: 'pay_y',
        signature: 'tampered',
        secretOverride: paySecret,
      }).valid,
      false
    );

    // Duplicate payment capture detection on same booking
    const { booking } = seedFixtureBooking('dup1');
    const firstCap = await cancellationRepo.recordCapturedPaymentTransaction({
      bookingId: booking.id,
      razorpayOrderId: 'order_dup1',
      razorpayPaymentId: 'pay_dup_first',
      razorpaySignature: 'sig_1',
      amount: 236,
    });
    assert.equal(firstCap.isDuplicatePaymentForBooking, false);

    const secondCap = await cancellationRepo.recordCapturedPaymentTransaction({
      bookingId: booking.id,
      razorpayOrderId: 'order_dup1',
      razorpayPaymentId: 'pay_dup_second',
      razorpaySignature: 'sig_2',
      amount: 236,
    });
    assert.equal(secondCap.isDuplicatePaymentForBooking, true);

    // Duplicate webhook idempotency check
    const evtPayload = {
      id: `evt_dup_check_${Date.now()}`,
      event: 'refund.processed',
      payload: { refund: { entity: { id: 'rfnd_nonexistent_idempotent' } } },
    };
    const w1 = await processRazorpayWebhookEvent(evtPayload);
    const w2 = await processRazorpayWebhookEvent(evtPayload);
    assert.equal(w2.duplicate, true);
    assert.equal(w2.status, 'duplicate_ignored');
  });

  test('7. Security audit: migration RLS, append-only audit logs, tamper guard, and zero leaked secret keys in frontend', () => {
    const sqlPath = path.resolve(process.cwd(), 'supabase/migrations/20261203000001_cancellation_refund_system.sql');
    const sql = fs.readFileSync(sqlPath, 'utf8');

    for (const table of [
      'cancellation_policies',
      'booking_policy_acceptances',
      'cancellation_requests',
      'refunds',
      'cancellation_audit_logs',
      'refund_audit_logs',
      'payment_orders',
      'payment_transactions',
      'payment_webhook_events',
    ]) {
      assert.ok(
        sql.includes(`ALTER TABLE public.${table} ENABLE ROW LEVEL SECURITY`),
        `Missing RLS enablement for ${table}`
      );
    }

    assert.ok(sql.includes('prevent_audit_log_mutation'));
    assert.ok(sql.includes('guard_booking_protected_columns'));
    assert.ok(sql.includes('is_cancellation_admin'));

    // Ensure no client component imports service-role or reads RAZORPAY_KEY_SECRET
    const clientDirs = ['src/components', 'src/app'];
    for (const dir of clientDirs) {
      const walk = (d: string) => {
        for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
          const full = path.join(d, entry.name);
          if (entry.isDirectory()) walk(full);
          else if (entry.isFile() && /\.(ts|tsx)$/.test(entry.name)) {
            const content = fs.readFileSync(full, 'utf8');
            if (content.includes("'use client'") || content.includes('"use client"')) {
              assert.equal(
                content.includes('service-role'),
                false,
                `Client component ${full} must never import service-role`
              );
              assert.equal(
                content.includes('RAZORPAY_KEY_SECRET'),
                false,
                `Client component ${full} must never reference RAZORPAY_KEY_SECRET`
              );
              assert.equal(
                content.includes('SUPABASE_SECRET_KEY'),
                false,
                `Client component ${full} must never reference SUPABASE_SECRET_KEY`
              );
            }
          }
        }
      };
      walk(path.resolve(process.cwd(), dir));
    }

    // Also verify createRazorpayRefund rejects invalid payment IDs cleanly without faking success
    return createRazorpayRefund({
      razorpayPaymentId: 'invalid_id',
      amountInr: 100,
      idempotencyKey: 'k1',
    }).then((res) => {
      assert.equal(res.ok, false);
      assert.equal(res.providerStatus, 'failed');
    });
  });

  test('8. Policy versioning, live metrics aggregation, refund webhook lifecycle & admin action guards', async () => {
    const {
      adminGetCancellationWorkspaceAction,
      adminApproveCancellationAndRefundAction,
      adminRejectCancellationAction,
    } = await import('../src/server/actions/cancellation-actions');

    // Unauthenticated callers cannot access admin operations
    const unauthWorkspace = await adminGetCancellationWorkspaceAction();
    assert.match(unauthWorkspace.error || '', /Forbidden/i);

    const unauthApprove = await adminApproveCancellationAndRefundAction({
      bookingId: crypto.randomUUID(),
      decisionReason: 'Unauthorized bypass',
      refundMode: 'full',
    });
    assert.match(unauthApprove.error || '', /Forbidden/i);

    const unauthReject = await adminRejectCancellationAction({
      requestId: crypto.randomUUID(),
      decisionReason: 'Unauthorized reject',
    });
    assert.match(unauthReject.error || '', /Forbidden/i);

    // Policy versioning preserves historical versions and keeps single active policy
    const adminId = crypto.randomUUID();
    const newPolicy = await cancellationRepo.createPolicyVersion({
      name: 'ParkBnB Strict Urban Parking Policy',
      description: 'Updated versioned policy',
      policyContent: '1. Restricted cancellation. 2. Full refund on owner unavailability.',
      policyVersion: `v2.0.${Date.now()}`,
      activateImmediately: true,
      adminUserId: adminId,
      adminEmail: 'admin@parkbnb.in',
    });
    assert.equal(newPolicy.success, true);

    const allPolicies = await cancellationRepo.getAllPolicies();
    const activePolicies = allPolicies.filter((p) => p.context === 'standard_parking' && p.is_active);
    assert.equal(activePolicies.length, 1);
    assert.equal(activePolicies[0].policy_version, newPolicy.policy?.policy_version);
    assert.ok(allPolicies.length >= 2);

    // Live dashboard metrics compute accurately from repository state
    const metrics = await cancellationRepo.getCancellationDashboardMetrics();
    assert.ok(metrics.totalRequests >= 2);
    assert.ok(metrics.refundsCompleted >= 1);

    // Refund webhook lifecycle: processing -> completed via refund.processed webhook
    const { booking, ownerProfile } = seedFixtureBooking('whref1');
    await cancellationRepo.recordCapturedPaymentTransaction({
      bookingId: booking.id,
      razorpayOrderId: 'order_whref1',
      razorpayPaymentId: 'pay_whref1',
      razorpaySignature: 'sig_whref1',
      amount: 236,
    });
    const req = await cancellationRepo.submitCancellationRequest({
      bookingId: booking.id,
      actorUserId: ownerProfile.id,
      requesterRole: 'provider',
      requestType: 'owner_unavailable',
      reason: 'Power outage at gate',
    });

    process.env.RAZORPAY_KEY_ID = 'rzp_test_wh';
    process.env.RAZORPAY_KEY_SECRET = 'rzp_sec_wh';
    const pendingMockFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          id: 'rfnd_pending_wh1',
          entity: 'refund',
          amount: 23600,
          currency: 'INR',
          payment_id: 'pay_whref1',
          status: 'pending',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );

    const approved = await cancellationRepo.approveCancellationAndRefund({
      requestId: req.request!.id,
      adminId,
      adminEmail: 'admin@parkbnb.in',
      decisionReason: 'Owner gate power failure confirmed',
      refundMode: 'full',
      fetchFn: pendingMockFetch,
    });
    assert.equal(approved.success, true);
    assert.equal(approved.refund?.status, 'processing');

    // Now simulate Razorpay webhook refund.processed confirming settlement
    const webhookRes = await processRazorpayWebhookEvent({
      id: `evt_refund_proc_${Date.now()}`,
      event: 'refund.processed',
      payload: {
        refund: {
          entity: {
            id: 'rfnd_pending_wh1',
            status: 'processed',
          },
        },
      },
    });
    assert.equal(webhookRes.status, 'refund_completed');

    const updatedRefund = await cancellationRepo.getRefundById(approved.refund!.id);
    assert.equal(updatedRefund?.status, 'completed');
    const updatedBooking = await repository.getBookingById(booking.id);
    assert.equal(updatedBooking?.refund_status, 'completed');
    assert.equal(updatedBooking?.payment_status, 'refunded');
  });
});
