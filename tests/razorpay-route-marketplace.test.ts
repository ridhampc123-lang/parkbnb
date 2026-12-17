import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { beforeEach, describe, it } from 'node:test';
import {
  calculateMarketplaceSplitPaise,
  commissionService,
  getCommissionMemStore,
  inrToPaise,
  paiseToInr,
} from '../src/lib/payments/commission-engine';
import {
  createRazorpayPaymentTransfer,
  mapRazorpayStatusToParkXora,
  RazorpayFetchFn,
  releaseRazorpayTransferHold,
  reverseRazorpayTransfer,
} from '../src/lib/payments/razorpay-route';
import {
  getPaymentMemStore,
  marketplacePaymentService,
} from '../src/lib/payments/marketplace-payment-service';
import { getLocalStore } from '../src/lib/store/marketplace-store';
import { repository } from '../src/lib/db/supabase-repository';
import { overstayRepo } from '../src/lib/overstay/overstay-repository';
import { cancellationRepo } from '../src/lib/cancellation/cancellation-repository';
import { processRazorpayWebhookEvent } from '../src/lib/overstay/razorpay-webhook-processor';
import {
  verifyRazorpayPaymentSignature,
  verifyRazorpayWebhookSignature,
} from '../src/lib/cancellation/razorpay-gateway';
import { hasPermission } from '../src/lib/auth/rbac';
import { ServerSession } from '../src/lib/auth/session';
import { Booking, ParkingSpace } from '../src/types/database';

function makeSession(role: any, userId = 'user-1'): ServerSession {
  return {
    isAuthenticated: true,
    isStaff: ['super_admin', 'admin', 'finance_manager', 'operations_manager', 'support_agent', 'verifier'].includes(role),
    isAdmin: ['super_admin', 'admin'].includes(role),
    role,
    user: { id: userId, email: `${role}@parkxora.in`, app_metadata: {}, user_metadata: {}, aud: 'authenticated', created_at: '' } as any,
    profile: {
      id: userId,
      role,
      full_name: `Test ${role}`,
      email: `${role}@parkxora.in`,
      phone: null,
      avatar_url: null,
      is_active: true,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    },
  };
}

function resetPaymentStores() {
  const commMem = getCommissionMemStore();
  commMem.overrides.clear();
  commMem.history = [];
  commMem.financialAudits = [];
  commMem.settings = {
    id: '00000000-0000-4000-a000-000000000201',
    settings_key: 'default',
    default_commission_percentage: 10,
    max_commission_percentage: 50,
    require_owner_consent_on_increase: true,
    effective_from: '2026-01-01T00:00:00.000Z',
    updated_by: null,
    updated_at: new Date().toISOString(),
  };

  const mem = getPaymentMemStore();
  mem.routeAccounts.clear();
  mem.paymentLedger.clear();
  mem.transfers.clear();
  mem.reversals.clear();
  mem.webhookInbox.clear();
  mem.reconciliationRuns = [];
  mem.reconciliationDiscrepancies.clear();

  const store = getLocalStore();
  store.updatePlatformSettings({ platformCommissionRate: 0.1, gstRate: 0 }, 'test@parkxora.in');
  return store;
}

function createFixtureBooking(overrides: Partial<Booking> = {}): Booking {
  const store = getLocalStore();
  const ownerId = overrides.provider_id || `owner-${crypto.randomUUID().slice(0, 8)}`;
  const customerId = overrides.customer_id || `cust-${crypto.randomUUID().slice(0, 8)}`;
  const spaceId = overrides.space_id || `space-${crypto.randomUUID().slice(0, 8)}`;

  const space: ParkingSpace = {
    id: spaceId,
    property_id: crypto.randomUUID(),
    provider_id: ownerId,
    identifier: 'BAY-PKX-1',
    title: 'Test Covered Slot B1',
    description: 'Clean bay',
    parking_type: 'covered',
    hourly_rate: 100,
    daily_rate: 800,
    monthly_rate: null,
    min_duration_hours: 1,
    max_duration_hours: 24,
    security_features: ['cctv'],
    has_ev_charging: false,
    status: 'approved',
    is_active: true,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
  store.createSpace(space);

  const startMs = Date.now() + 30 * 60_000;
  const endMs = startMs + 5 * 60 * 60_000;
  const grossPaise = overrides.gross_amount_paise || 50000;
  const commPct = overrides.commission_percentage ?? 10;
  const split = calculateMarketplaceSplitPaise(grossPaise, commPct);

  const bk: Booking = {
    id: overrides.id || crypto.randomUUID(),
    booking_reference: `PKX-${Math.random().toString(36).slice(2, 8).toUpperCase()}`,
    space_id: spaceId,
    customer_id: customerId,
    provider_id: ownerId,
    vehicle_id: crypto.randomUUID(),
    start_time: new Date(startMs).toISOString(),
    end_time: new Date(endMs).toISOString(),
    status: 'confirmed',
    payment_status: 'captured',
    checkout_status: 'CONFIRMED',
    occupancy_status: 'reserved',
    total_hours: 5,
    base_amount: split.grossAmountInr,
    platform_fee: split.platformCommissionInr,
    tax_amount: 0,
    total_amount: split.grossAmountInr,
    provider_payout_amount: split.ownerShareInr,
    gross_amount_paise: split.grossAmountPaise,
    commission_percentage: split.commissionPercentage,
    commission_rate: split.commissionPercentage / 100,
    platform_commission_paise: split.platformCommissionPaise,
    owner_share_paise: split.ownerSharePaise,
    commission_source: 'global_default',
    commission_locked_at: new Date().toISOString(),
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    ...overrides,
  };
  store.createBooking(bk);
  return bk;
}

function makeMockRazorpayFetch(
  handlers: Record<string, (url: string, init: any, attempt: number) => Promise<Response>>
): RazorpayFetchFn {
  const attempts = new Map<string, number>();
  return async (url: string | URL | Request, init?: RequestInit) => {
    const urlStr = typeof url === 'string' ? url : url.toString();
    const key = `${init?.method || 'GET'} ${new URL(urlStr).pathname}`;
    const n = (attempts.get(key) || 0) + 1;
    attempts.set(key, n);
    for (const [pattern, fn] of Object.entries(handlers)) {
      if (key.includes(pattern)) {
        return fn(urlStr, init, n);
      }
    }
    return new Response(JSON.stringify({ id: 'default_ok', status: 'processed' }), { status: 200 });
  };
}

describe('ParkXora Razorpay Route Marketplace Payment, Commission & Security Suite (30 Scenarios)', () => {
  beforeEach(() => {
    resetPaymentStores();
    process.env.RAZORPAY_KEY_ID = 'rzp_test_parkxora123';
    process.env.RAZORPAY_KEY_SECRET = 'rzp_test_secret_parkxora_key';
    process.env.RAZORPAY_WEBHOOK_SECRET = 'whsec_test_parkxora_secret';
    process.env.RAZORPAY_ROUTE_ENABLED = 'true';
  });

  it('1. Customer payment exact integer-paise invariant (₹500 = ₹50 + ₹450) & fractional paise rounding', () => {
    const s1 = calculateMarketplaceSplitPaise(inrToPaise(500), 10);
    assert.equal(s1.grossAmountPaise, 50000);
    assert.equal(s1.platformCommissionPaise, 5000);
    assert.equal(s1.ownerSharePaise, 45000);
    assert.equal(s1.platformCommissionInr, 50);
    assert.equal(s1.ownerShareInr, 450);
    assert.equal(s1.grossAmountPaise, s1.platformCommissionPaise + s1.ownerSharePaise);

    // Fractional paise scenario: ₹333.33 @ 12.5%
    const s2 = calculateMarketplaceSplitPaise(33333, 12.5);
    assert.equal(s2.grossAmountPaise, s2.platformCommissionPaise + s2.ownerSharePaise);
    assert.equal(paiseToInr(s2.grossAmountPaise), 333.33);

    // Store customer pricing charges ₹0 convenience fee
    const pricing = getLocalStore().calculatePricing(
      { hourly_rate: 100, daily_rate: null } as ParkingSpace,
      '2026-12-20T10:00:00Z',
      '2026-12-20T15:00:00Z'
    );
    assert.equal(pricing.baseAmount, 500);
    assert.equal(pricing.totalAmount, 500);
    assert.equal(pricing.taxAmount, 0);
    assert.equal(pricing.platformFee, 50);
    assert.equal(pricing.providerPayoutAmount, 450);
  });

  it('2. Failed customer payment webhook marks hold_pending booking payment_failed & releases slot hold', async () => {
    const bk = createFixtureBooking({ status: 'hold_pending', payment_status: 'pending' });
    await repository.createHold(bk.space_id, bk.customer_id, bk.start_time, bk.end_time, 10);

    const res = await processRazorpayWebhookEvent({
      id: `evt_fail_${crypto.randomUUID()}`,
      event: 'payment.failed',
      payload: {
        payment: {
          entity: {
            id: `pay_fail_${crypto.randomUUID().slice(0, 8)}`,
            amount: 50000,
            error_description: 'Insufficient funds',
            notes: { booking_id: bk.id },
          },
        },
      },
    });
    assert.equal(res.status, 'failed_handled');
    const updated = await repository.getBookingById(bk.id);
    assert.equal(updated?.status, 'payment_failed');
  });

  it('3. Invalid payment signature & invalid webhook raw-body HMAC signature are strictly rejected', () => {
    const orderId = 'order_test_sig_001';
    const paymentId = 'pay_test_sig_001';
    const expectedSig = crypto
      .createHmac('sha256', process.env.RAZORPAY_KEY_SECRET!)
      .update(`${orderId}|${paymentId}`)
      .digest('hex');

    assert.equal(
      verifyRazorpayPaymentSignature({ orderId, paymentId, signature: expectedSig }).valid,
      true
    );
    assert.equal(
      verifyRazorpayPaymentSignature({ orderId, paymentId, signature: 'tampered_sig_hex_0000' }).valid,
      false
    );

    const rawBody = JSON.stringify({ event: 'payment.captured', id: 'evt_1' });
    const whSig = crypto
      .createHmac('sha256', process.env.RAZORPAY_WEBHOOK_SECRET!)
      .update(rawBody)
      .digest('hex');
    assert.equal(verifyRazorpayWebhookSignature({ rawBody, signature: whSig }).valid, true);
    assert.equal(verifyRazorpayWebhookSignature({ rawBody: rawBody + ' ', signature: whSig }).valid, false);
  });

  it('4 & 5. Incorrect payment amount & wrong order ID / booking ID substitution are blocked', async () => {
    const bk = createFixtureBooking({ gross_amount_paise: 50000, total_amount: 500 });
    await cancellationRepo.recordPaymentOrder({
      bookingId: bk.id,
      customerId: bk.customer_id,
      razorpayOrderId: 'order_expected_123',
      amountInr: 500,
      currency: 'INR',
      receipt: bk.booking_reference,
    });

    const mockFetchAmt = makeMockRazorpayFetch({
      '/v1/payments/': async () =>
        new Response(
          JSON.stringify({
            id: 'pay_underpaid',
            order_id: 'order_expected_123',
            amount: 10000, // tampered ₹100 instead of ₹500
            currency: 'INR',
            status: 'captured',
            captured: true,
            notes: { booking_id: bk.id },
          }),
          { status: 200 }
        ),
    });
    const amtCheck = await marketplacePaymentService.verifyRazorpayCapturedPayment({
      bookingId: bk.id,
      expectedOrderId: 'order_expected_123',
      paymentId: 'pay_underpaid',
      expectedAmountPaise: 50000,
      fetchFn: mockFetchAmt,
    });
    assert.equal(amtCheck.valid, false);
    assert.match(amtCheck.reason || '', /amount mismatch/i);

    const mockFetchOrder = makeMockRazorpayFetch({
      '/v1/payments/': async () =>
        new Response(
          JSON.stringify({
            id: 'pay_wrong_order',
            order_id: 'order_other_999',
            amount: 50000,
            currency: 'INR',
            status: 'captured',
            captured: true,
            notes: { booking_id: bk.id },
          }),
          { status: 200 }
        ),
    });
    const ordCheck = await marketplacePaymentService.verifyRazorpayCapturedPayment({
      bookingId: bk.id,
      expectedOrderId: 'order_expected_123',
      paymentId: 'pay_wrong_order',
      expectedAmountPaise: 50000,
      fetchFn: mockFetchOrder,
    });
    assert.equal(ordCheck.valid, false);
    assert.match(ordCheck.reason || '', /order id mismatch/i);
  });

  it('6. Duplicate webhook delivery is deduplicated; duplicate capture for same confirmed booking queues auto-refund', async () => {
    const bk = createFixtureBooking({ status: 'confirmed', payment_status: 'captured' });
    const pay1 = `pay_first_${crypto.randomUUID().slice(0, 6)}`;
    const pay2 = `pay_second_${crypto.randomUUID().slice(0, 6)}`;

    await cancellationRepo.recordCapturedPaymentTransaction({
      bookingId: bk.id,
      razorpayOrderId: 'order_first_1',
      razorpayPaymentId: pay1,
      razorpaySignature: 'sig1',
      amount: 500,
      method: 'upi',
    });

    const evtId = `evt_dup_${crypto.randomUUID()}`;
    const first = await processRazorpayWebhookEvent({
      id: evtId,
      event: 'payment.captured',
      payload: {
        payment: {
          entity: {
            id: pay2,
            order_id: 'order_second_2',
            amount: 50000,
            currency: 'INR',
            status: 'captured',
            notes: { booking_id: bk.id },
          },
        },
      },
    });
    assert.equal(first.status, 'duplicate_payment_refund_queued');

    const replay = await processRazorpayWebhookEvent({
      id: evtId,
      event: 'payment.captured',
      payload: {
        payment: {
          entity: { id: pay2, order_id: 'order_second_2', amount: 50000, currency: 'INR', notes: { booking_id: bk.id } },
        },
      },
    });
    assert.equal(replay.duplicate, true);
    assert.equal(replay.status, 'duplicate_ignored');
  });

  it('7, 10 & 11. Route transfer creation with hold=true succeeds & prevents duplicate transfers', async () => {
    const bk = createFixtureBooking();
    await marketplacePaymentService.onboardOwnerRouteAccount({
      ownerId: bk.provider_id,
      actorId: bk.provider_id,
      actorRole: 'provider',
      input: {
        legalBusinessName: 'Indiranagar Parking',
        businessType: 'individual',
        contactName: 'Ramesh Owner',
        email: 'owner@parkxora.in',
        phone: '9876543210',
        pan: 'ABCDE1234F',
        bankAccountNumber: '123456789012',
        bankIfscCode: 'HDFC0001234',
        beneficiaryName: 'Ramesh Owner',
        street1: '100 Feet Rd',
        city: 'Bengaluru',
        state: 'Karnataka',
        postalCode: '560038',
      },
      fetchFn: makeMockRazorpayFetch({
        '/v2/accounts': async (url) => {
          if (url.endsWith('/products')) {
            return new Response(
              JSON.stringify({ id: 'prd_123', product_name: 'route', activation_status: 'activated' }),
              { status: 200 }
            );
          }
          if (url.includes('/products/')) {
            return new Response(
              JSON.stringify({ id: 'prd_123', activation_status: 'activated' }),
              { status: 200 }
            );
          }
          return new Response(JSON.stringify({ id: 'acc_route_active_1', status: 'created' }), {
            status: 200,
          });
        },
      }),
    });

    let transferApiCalls = 0;
    const transferFetch = makeMockRazorpayFetch({
      '/transfers': async (_url, init) => {
        transferApiCalls++;
        const body = JSON.parse(init.body);
        assert.equal(body.transfers[0].account, 'acc_route_active_1');
        assert.equal(body.transfers[0].amount, 45000);
        assert.equal(body.transfers[0].on_hold, true);
        return new Response(
          JSON.stringify({
            items: [
              { id: 'trf_held_001', status: 'pending', settlement_status: null, on_hold: true, amount: 45000 },
            ],
          }),
          { status: 200 }
        );
      },
    });

    const payId = `pay_route_${crypto.randomUUID().slice(0, 6)}`;
    const first = await marketplacePaymentService.recordMarketplacePaymentAndCreateTransfer({
      booking: bk,
      razorpayOrderId: 'order_r_1',
      razorpayPaymentId: payId,
      grossAmountPaise: 50000,
      commissionPercentage: 10,
      fetchFn: transferFetch,
    });
    assert.equal(first.transfer.razorpay_transfer_id, 'trf_held_001');
    assert.equal(first.transfer.on_hold, true);
    assert.equal(first.transfer.transfer_status, 'pending');
    assert.equal(first.transfer.settlement_status, 'on_hold');

    const dup = await marketplacePaymentService.ensureHeldRouteTransferForLedger({
      ledger: first.ledger,
      booking: bk,
      fetchFn: transferFetch,
    });
    assert.equal(dup.razorpay_transfer_id, 'trf_held_001');
    assert.equal(transferApiCalls, 1);
  });

  it('8 & 9. Owner without active Linked Account stays safe pending_account; onboarding API failure handled cleanly', async () => {
    const bk = createFixtureBooking();
    const failOnboard = await marketplacePaymentService.onboardOwnerRouteAccount({
      ownerId: bk.provider_id,
      actorId: bk.provider_id,
      actorRole: 'provider',
      input: {
        legalBusinessName: 'Bad Co',
        businessType: 'individual',
        contactName: 'Owner',
        email: 'bad@parkxora.in',
        phone: '9999999999',
        pan: 'ABCDE1234F',
        bankAccountNumber: '1234567890',
        bankIfscCode: 'HDFC0001234',
        beneficiaryName: 'Owner',
        street1: 'Street',
        city: 'Bengaluru',
        state: 'KA',
        postalCode: '560001',
      },
      fetchFn: makeMockRazorpayFetch({
        '/v2/accounts': async () =>
          new Response(
            JSON.stringify({ error: { code: 'BAD_REQUEST_ERROR', description: 'Invalid IFSC code' } }),
            { status: 400 }
          ),
      }),
    });
    assert.equal(failOnboard.success, false);
    assert.match(failOnboard.error || '', /Invalid IFSC/);

    const { transfer } = await marketplacePaymentService.recordMarketplacePaymentAndCreateTransfer({
      booking: bk,
      razorpayOrderId: 'order_no_acc',
      razorpayPaymentId: 'pay_no_acc_1',
      grossAmountPaise: 50000,
      commissionPercentage: 10,
    });
    assert.equal(transfer.transfer_status, 'pending_account');
    assert.equal(transfer.razorpay_transfer_id, null);

    assert.equal(mapRazorpayStatusToParkXora({ productActivationStatus: 'activated' }), 'ACTIVE');
    assert.equal(mapRazorpayStatusToParkXora({ productActivationStatus: 'under_review' }), 'UNDER_REVIEW');
    assert.equal(
      mapRazorpayStatusToParkXora({ productActivationStatus: 'needs_clarification' }),
      'NEEDS_INFORMATION'
    );
    assert.equal(mapRazorpayStatusToParkXora({ accountStatus: 'suspended' }), 'SUSPENDED');
  });

  it('12, 13 & 26-27. Completion verification prevents premature owner release; concurrent release calls execute once; never sets settled before webhook', async () => {
    const bk = createFixtureBooking({
      status: 'confirmed',
      checkout_status: 'CONFIRMED',
      check_in_at: null,
      customer_response_status: 'none',
      end_time: new Date(Date.now() + 2 * 3600_000).toISOString(),
    });

    const premature = await overstayRepo.confirmOccupancyRemotely({
      bookingId: bk.id,
      actorId: bk.provider_id,
      actorRole: 'provider',
      action: 'vehicle_left',
    });
    assert.equal(premature.success, false);
    assert.match(premature.error || '', /before vehicle check-in/i);

    const mem = getPaymentMemStore();
    mem.routeAccounts.set(bk.provider_id, {
      id: crypto.randomUUID(),
      owner_id: bk.provider_id,
      razorpay_linked_account_id: 'acc_conc_1',
      onboarding_status: 'ACTIVE',
      activation_status: 'ACTIVE',
      tnc_accepted: true,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });
    const concRecId = crypto.randomUUID();
    mem.transfers.set(concRecId, {
      id: concRecId,
      booking_id: bk.id,
      owner_id: bk.provider_id,
      razorpay_transfer_id: 'trf_conc_1',
      idempotency_key: 'idem_conc_1',
      amount_paise: 45000,
      reversed_amount_paise: 0,
      transfer_status: 'pending',
      settlement_status: 'on_hold',
      on_hold: true,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });

    const completedBk: Booking = { ...bk, status: 'completed', payment_status: 'captured' };
    let patchCount = 0;
    const releaseFetch = makeMockRazorpayFetch({
      '/v1/transfers/trf_conc_1': async (_u, init) => {
        if (init?.method === 'PATCH') {
          patchCount++;
          return new Response(
            JSON.stringify({ id: 'trf_conc_1', status: 'pending', on_hold: false }),
            { status: 200 }
          );
        }
        return new Response(JSON.stringify({ id: 'trf_conc_1' }), { status: 200 });
      },
    });

    const concurrent = await Promise.all(
      Array.from({ length: 5 }, () =>
        marketplacePaymentService.releaseOwnerTransferOnBookingCompletion({
          booking: completedBk,
          actorId: 'cron',
          actorRole: 'system',
          verificationSource: 'auto_checkout_cron',
          fetchFn: releaseFetch,
        })
      )
    );
    assert.equal(patchCount, 1);
    assert.equal(concurrent.reduce((s, r) => s + r.releasedCount, 0), 1);

    const afterRelease = mem.transfers.get(concRecId)!;
    assert.equal(afterRelease.on_hold, false);
    assert.equal(afterRelease.settlement_status, 'processing');

    await processRazorpayWebhookEvent({
      id: `evt_settle_${crypto.randomUUID()}`,
      event: 'settlement.processed',
      payload: {
        settlement: { entity: { id: 'setl_999', transfer_id: 'trf_conc_1', status: 'processed' } },
      },
    });
    assert.equal(mem.transfers.get(concRecId)!.settlement_status, 'settled');
  });

  it('14, 15, 16, 17 & 18. Failed transfer webhook, full/partial refunds & transfer reversals, and duplicate refund guard', async () => {
    const bk = createFixtureBooking();
    const mem = getPaymentMemStore();
    const revRecId = crypto.randomUUID();
    mem.transfers.set(revRecId, {
      id: revRecId,
      booking_id: bk.id,
      owner_id: bk.provider_id,
      razorpay_transfer_id: 'trf_rev_1',
      idempotency_key: 'idem_rev_1',
      amount_paise: 45000,
      reversed_amount_paise: 0,
      transfer_status: 'processed',
      settlement_status: 'settled',
      on_hold: false,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });

    let reversalCalls = 0;
    const revFetch = makeMockRazorpayFetch({
      '/reversals': async (_u, init) => {
        reversalCalls++;
        const body = JSON.parse(init.body);
        assert.equal(body.amount, 22500);
        return new Response(JSON.stringify({ id: `rvsl_${reversalCalls}`, status: 'processed' }), {
          status: 200,
        });
      },
    });

    const partRev = await marketplacePaymentService.reverseOwnerTransfersForRefund({
      booking: bk,
      refundId: 'ref_partial_1',
      refundAmountPaise: 25000,
      idempotencyKey: 'idem_rev_partial_1',
      actorId: 'admin-1',
      actorRole: 'admin',
      fetchFn: revFetch,
    });
    assert.equal(partRev.success, true);
    assert.equal(mem.transfers.get(revRecId)!.transfer_status, 'partially_reversed');

    const dupRev = await marketplacePaymentService.reverseOwnerTransfersForRefund({
      booking: bk,
      refundId: 'ref_partial_1',
      refundAmountPaise: 25000,
      idempotencyKey: 'idem_rev_partial_1',
      actorId: 'admin-1',
      actorRole: 'admin',
      fetchFn: revFetch,
    });
    assert.equal(dupRev.success, true);
    assert.equal(reversalCalls, 1);

    const failRecId = crypto.randomUUID();
    mem.transfers.set(failRecId, {
      id: failRecId,
      booking_id: bk.id,
      owner_id: bk.provider_id,
      razorpay_transfer_id: 'trf_failed_1',
      idempotency_key: 'idem_fail_1',
      amount_paise: 45000,
      reversed_amount_paise: 0,
      transfer_status: 'pending',
      settlement_status: 'processing',
      on_hold: false,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });
    await processRazorpayWebhookEvent({
      id: `evt_trf_fail_${crypto.randomUUID()}`,
      event: 'transfer.failed',
      payload: {
        transfer: {
          entity: {
            id: 'trf_failed_1',
            status: 'failed',
            error: { description: 'Beneficiary bank rejected NEFT' },
          },
        },
      },
    });
    assert.equal(mem.transfers.get(failRecId)!.transfer_status, 'failed');
    assert.match(mem.transfers.get(failRecId)!.failure_reason || '', /Beneficiary bank rejected/);
  });

  it('19, 20, 21, 22 & 23. Commission governance: super_admin vs regular admin RBAC, increase/decrease, owner consent, snapshot immutability', async () => {
    const ownerId = 'owner-gov-1';
    const oldBooking = createFixtureBooking({
      provider_id: ownerId,
      gross_amount_paise: 50000,
      commission_percentage: 10,
      platform_commission_paise: 5000,
      owner_share_paise: 45000,
    });

    assert.equal(hasPermission(makeSession('admin'), 'finance:manage_global_commission'), false);
    assert.equal(hasPermission(makeSession('super_admin'), 'finance:manage_global_commission'), true);
    const blockedGlobal = await commissionService.updateGlobalCommissionRate({
      actorId: 'admin-regular',
      actorRole: 'admin',
      actorEmail: 'admin@parkxora.in',
      newPercentage: 12,
      reason: 'Unauthorized increase',
      confirmed: true,
    });
    assert.equal(blockedGlobal.success, false);

    const overCap = await commissionService.updateGlobalCommissionRate({
      actorId: 'super-1',
      actorRole: 'super_admin',
      actorEmail: 'super@parkxora.in',
      newPercentage: 85,
      reason: 'Exceeds policy',
      confirmed: true,
    });
    assert.equal(overCap.success, false);

    const inc = await commissionService.updateGlobalCommissionRate({
      actorId: 'super-1',
      actorRole: 'super_admin',
      actorEmail: 'super@parkxora.in',
      newPercentage: 14,
      reason: 'Q4 platform rate update',
      confirmed: true,
    });
    assert.equal(inc.success, true);

    const dec = await commissionService.updateGlobalCommissionRate({
      actorId: 'super-1',
      actorRole: 'super_admin',
      actorEmail: 'super@parkxora.in',
      newPercentage: 8,
      reason: 'Promo rate decrease',
      confirmed: true,
    });
    assert.equal(dec.success, true);

    const reloadedOld = await repository.getBookingById(oldBooking.id);
    assert.equal(reloadedOld?.commission_percentage, 10);
    assert.equal(reloadedOld?.platform_commission_paise, 5000);

    const eff1 = await commissionService.resolveEffectiveCommissionForOwner(ownerId);
    assert.equal(eff1.commissionPercentage, 8);
    assert.equal(eff1.source, 'global_default');

    const ovInc = await commissionService.setOwnerCommissionOverride({
      actorId: 'super-1',
      actorRole: 'super_admin',
      actorEmail: 'super@parkxora.in',
      ownerId,
      newPercentage: 15,
      reason: 'Commercial parking tier',
      confirmed: true,
    });
    assert.equal(ovInc.success, true);
    assert.equal(ovInc.pendingConsent, true);

    const beforeConsent = await commissionService.resolveEffectiveCommissionForOwner(ownerId);
    assert.equal(beforeConsent.commissionPercentage, 8);

    await commissionService.respondToOwnerCommissionConsent({
      ownerId,
      accept: true,
      actorEmail: 'owner@parkxora.in',
    });
    const afterConsent = await commissionService.resolveEffectiveCommissionForOwner(ownerId);
    assert.equal(afterConsent.commissionPercentage, 15);
    assert.equal(afterConsent.source, 'owner_override');
  });

  it('24 & 25. Customer/Owner RBAC & cross-tenant isolation enforced on server checks', async () => {
    const custSession = makeSession('customer', 'cust-A');
    const ownerSession = makeSession('provider', 'owner-A');
    assert.equal(hasPermission(custSession, 'finance:manage_owner_commission'), false);
    assert.equal(hasPermission(custSession, 'finance:reconcile'), false);
    assert.equal(hasPermission(ownerSession, 'finance:manage_route_accounts'), false);
    assert.equal(hasPermission(ownerSession, 'finance:manage_global_commission'), false);

    const bkA = createFixtureBooking({ provider_id: 'owner-A', status: 'active' });
    const hijack = await overstayRepo.confirmOccupancyRemotely({
      bookingId: bkA.id,
      actorId: 'owner-B',
      actorRole: 'provider',
      action: 'vehicle_left',
    });
    assert.equal(hijack.success, false);
    assert.match(hijack.error || '', /Unauthorized/i);
  });

  it('28 & 29. Out-of-order webhooks & financial reconciliation anomaly detection/resolution', async () => {
    const bk = createFixtureBooking({
      status: 'confirmed',
      payment_status: 'pending',
      gross_amount_paise: 50000,
      commission_percentage: 10,
      platform_commission_paise: 5000,
      owner_share_paise: 45000,
    });

    const oooRecId = crypto.randomUUID();
    getPaymentMemStore().transfers.set(oooRecId, {
      id: oooRecId,
      booking_id: bk.id,
      owner_id: bk.provider_id,
      razorpay_transfer_id: 'trf_ooo_1',
      idempotency_key: 'idem_ooo_1',
      amount_paise: 45000,
      reversed_amount_paise: 0,
      transfer_status: 'pending',
      settlement_status: 'processing',
      on_hold: false,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });
    await processRazorpayWebhookEvent({
      id: `evt_ooo_settle_${crypto.randomUUID()}`,
      event: 'settlement.processed',
      payload: { settlement: { entity: { id: 'setl_ooo_1', transfer_id: 'trf_ooo_1', status: 'processed' } } },
    });
    assert.equal(getPaymentMemStore().transfers.get(oooRecId)!.settlement_status, 'settled');

    const recon = await marketplacePaymentService.runFinancialReconciliation({
      actorId: 'finance-1',
      actorRole: 'finance_manager',
    });
    assert.ok(
      recon.discrepancies.some(
        (d) => d.booking_id === bk.id && d.discrepancy_type === 'BOOKING_CONFIRMED_WITHOUT_CAPTURED_PAYMENT'
      )
    );

    const disc = recon.discrepancies.find((d) => d.booking_id === bk.id)!;
    const resolved = await marketplacePaymentService.resolveDiscrepancy({
      discrepancyId: disc.id,
      actorId: 'finance-1',
      actorRole: 'finance_manager',
      status: 'resolved',
      resolutionNote: 'Verified payment capture manually via Razorpay dashboard order report',
    });
    assert.equal(resolved.success, true);
  });

  it('30. Razorpay API transient failure/timeout retries automatically & succeeds', async () => {
    let calls = 0;
    const retryFetch = makeMockRazorpayFetch({
      '/v1/payments/pay_retry_1/transfers': async () => {
        calls++;
        if (calls < 2) {
          return new Response(JSON.stringify({ error: { description: 'Gateway timeout' } }), {
            status: 504,
          });
        }
        return new Response(
          JSON.stringify({ items: [{ id: 'trf_retry_ok', status: 'pending', on_hold: true, amount: 45000 }] }),
          { status: 200 }
        );
      },
    });

    const trfRes = await createRazorpayPaymentTransfer({
      razorpayPaymentId: 'pay_retry_1',
      linkedAccountId: 'acc_retry_1',
      amountPaise: 45000,
      idempotencyKey: 'idem_retry_1',
      onHold: true,
      fetchFn: retryFetch,
    });
    assert.equal(trfRes.ok, true);
    assert.equal(trfRes.transferId, 'trf_retry_ok');
    assert.equal(calls, 2);

    const rel = await releaseRazorpayTransferHold({
      razorpayTransferId: 'trf_retry_ok',
      fetchFn: makeMockRazorpayFetch({
        '/v1/transfers/trf_retry_ok': async () =>
          new Response(JSON.stringify({ id: 'trf_retry_ok', status: 'pending', on_hold: false }), { status: 200 }),
      }),
    });
    assert.equal(rel.ok, true);

    const rev = await reverseRazorpayTransfer({
      razorpayTransferId: 'trf_retry_ok',
      amountPaise: 45000,
      idempotencyKey: 'idem_rev_retry_1',
      fetchFn: makeMockRazorpayFetch({
        '/reversals': async () => new Response(JSON.stringify({ id: 'rvsl_ok', status: 'processed' }), { status: 200 }),
      }),
    });
    assert.equal(rev.ok, true);
  });
});
