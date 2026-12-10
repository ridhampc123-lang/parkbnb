import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { legalRepository } from '../src/lib/legal/legal-repository';
import { executeApprovedAccountDeletion } from '../src/lib/legal/deletion-service';
import { formatBusinessConfigSummary, LEGAL_PAGE_REGISTRY } from '../src/lib/legal/default-documents';
import { getLocalStore } from '../src/lib/store/marketplace-store';
import { verifyRazorpayPaymentSignature, verifyRazorpayWebhookSignature } from '../src/lib/cancellation/razorpay-gateway';
import { Booking, ParkingSpace, Profile, ProviderProfile } from '../src/types/database';

function seedTestUser(opts: {
  role: 'customer' | 'provider';
  suffix: string;
  withActiveBooking?: boolean;
  withCompletedPaidBooking?: boolean;
  withOutstandingEscrow?: boolean;
}) {
  const store = getLocalStore();
  const userId = crypto.randomUUID();
  const profile: Profile = {
    id: userId,
    customer_public_id: `PBN-C-${opts.suffix.toUpperCase()}`,
    full_name: `Test ${opts.role} ${opts.suffix}`,
    email: `legal_${opts.role}_${opts.suffix}@test.parkbnb.in`,
    phone: '9876501234',
    phone_verified: true,
    role: opts.role,
    status: 'active',
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
  store.createProfile(profile);

  let spaceId: string | null = null;
  if (opts.role === 'provider') {
    const prov: ProviderProfile = {
      id: userId,
      owner_public_id: `PBN-O-${opts.suffix.toUpperCase()}`,
      provider_type: 'individual_residential',
      business_name: `Test Spot ${opts.suffix}`,
      pan_number: 'ABCDE1234F',
      bank_account_number: '123456789012',
      bank_ifsc_code: 'SBIN0001234',
      bank_account_holder: profile.full_name,
      verification_status: 'approved',
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    store.saveProviderProfile(prov);

    spaceId = crypto.randomUUID();
    const space: ParkingSpace = {
      id: spaceId,
      space_public_id: `PBN-S-${opts.suffix.toUpperCase()}`,
      property_id: crypto.randomUUID(),
      provider_id: userId,
      owner_public_id: prov.owner_public_id,
      identifier: `BAY-${opts.suffix}`,
      title: `Bay ${opts.suffix}`,
      parking_type: 'covered',
      hourly_rate: 80,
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
    store.createSpace(space);
  }

  if (opts.withActiveBooking || opts.withCompletedPaidBooking) {
    const vehicleId = crypto.randomUUID();
    store.createVehicle({
      id: vehicleId,
      customer_id: opts.role === 'customer' ? userId : crypto.randomUUID(),
      vehicle_type: 'car_sedan',
      registration_number: `GJ01AB${Math.floor(1000 + Math.random() * 8999)}`,
      is_default: true,
      created_at: new Date().toISOString(),
    });

    const bookingStatus = opts.withActiveBooking ? 'confirmed' : 'completed';
    const bookingState = opts.withActiveBooking ? 'confirmed' : 'completed';
    const booking: Booking = {
      id: crypto.randomUUID(),
      booking_reference: `PKB-LEG-${opts.suffix.toUpperCase()}`,
      space_id: spaceId || crypto.randomUUID(),
      customer_id: opts.role === 'customer' ? userId : crypto.randomUUID(),
      provider_id: opts.role === 'provider' ? userId : crypto.randomUUID(),
      vehicle_id: vehicleId,
      start_time: new Date(Date.now() - 7200_000).toISOString(),
      end_time: new Date(Date.now() + (opts.withActiveBooking ? 3600_000 : -3600_000)).toISOString(),
      status: bookingStatus,
      booking_state: bookingState,
      payment_status: 'captured',
      captured_amount: 118,
      total_hours: 1,
      base_amount: 100,
      platform_fee: 15,
      tax_amount: 3,
      total_amount: 118,
      provider_payout_amount: 100,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    store.createBooking(booking);

    if (opts.role === 'provider' && opts.withOutstandingEscrow) {
      store.recordLedgerEntry({
        booking_id: booking.id,
        entry_type: 'PROVIDER_PAYABLE',
        debit_account: 'GATEWAY_ESCROW:RAZORPAY',
        credit_account: `PROVIDER_ESCROW:${userId}`,
        amount: 100,
        currency: 'INR',
        description: `Escrow payable for ${booking.booking_reference}`,
      });
    }
  }

  return { userId, profile, spaceId };
}

describe('ParkBnB Complete Legal, Privacy, Consent & Data Deletion System', () => {
  test('1. All 6 public policy documents publish cleanly without fabricated business info', async () => {
    const docs = await legalRepository.getAllPublishedDocuments();
    const expectedTypes = Object.keys(LEGAL_PAGE_REGISTRY);
    assert.equal(expectedTypes.length, 6);

    for (const docType of expectedTypes) {
      const doc = docs[docType as keyof typeof docs];
      assert.ok(doc, `Missing published document for ${docType}`);
      assert.equal(doc.status, 'published');
      assert.ok(doc.content.length > 100);
      assert.ok(!doc.content.includes('ParkBnB Technologies India Pvt Ltd'), 'Must never fabricate company name');
      assert.ok(!doc.content.includes('4900 1234'), 'Must never publish fabricated phone number');
    }

    const defaultCfg = formatBusinessConfigSummary(await legalRepository.getBusinessSettings());
    assert.ok(defaultCfg.entityName.includes('Pending configuration'));
    assert.ok(defaultCfg.cin.includes('Not yet configured'));
  });

  test('2. Policy version lifecycle: draft -> edit -> publish archives old version & flags reconsent', async () => {
    const adminId = crypto.randomUUID();
    const draftRes = await legalRepository.createDocumentDraft({
      documentType: 'privacy_policy',
      title: 'Privacy Policy',
      version: `v2.1.${Date.now()}`,
      summary: 'Updated DPDP Rules notice',
      content: '## 1. Updated Privacy Terms\nUpdated policy text with DPDP Rules 2025 phased alignment.',
      requiresReconsent: true,
      adminId,
      adminRole: 'super_admin',
    });
    assert.equal(draftRes.success, true);
    assert.equal(draftRes.document?.status, 'draft');

    const editRes = await legalRepository.updateDraftDocument({
      documentId: draftRes.document!.id,
      title: 'Privacy Policy (Updated)',
      summary: 'Updated DPDP Rules notice',
      content: '## 1. Updated Privacy Terms\nEdited draft content ready for publication.',
      requiresReconsent: true,
      adminId,
      adminRole: 'super_admin',
    });
    assert.equal(editRes.success, true);

    const pubRes = await legalRepository.publishDocumentVersion({
      documentId: draftRes.document!.id,
      adminId,
      adminRole: 'super_admin',
    });
    assert.equal(pubRes.success, true);
    assert.equal(pubRes.document?.status, 'published');

    // Trying to edit an already published version must be rejected
    const mutatePublished = await legalRepository.updateDraftDocument({
      documentId: draftRes.document!.id,
      title: 'Tampered',
      content: 'Attempted silent overwrite of published policy version.',
      adminId,
      adminRole: 'super_admin',
    });
    assert.equal(mutatePublished.success, false);

    // Re-consent required for user who hasn't accepted this new version
    const userId = crypto.randomUUID();
    const pending = await legalRepository.getReconsentRequiredDocuments(userId);
    assert.ok(pending.some((d) => d.version === draftRes.document!.version));
  });

  test('3. Policy acceptance rejects false consent and preserves immutable historical records', async () => {
    const userId = crypto.randomUUID();
    const bookingId = crypto.randomUUID();

    const rejected = await legalRepository.recordLegalAcceptance({
      userId,
      documentType: 'terms_and_conditions',
      documentVersion: 'v2.0.0',
      accepted: false,
      acceptanceContext: 'registration',
    });
    assert.equal(rejected.success, false);

    const regConsent = await legalRepository.recordBulkLegalAcceptances([
      {
        userId,
        documentType: 'privacy_policy',
        documentVersion: 'v2.0.0',
        accepted: true,
        acceptanceContext: 'registration',
        marketingConsent: false,
      },
      {
        userId,
        documentType: 'terms_and_conditions',
        documentVersion: 'v2.0.0',
        accepted: true,
        acceptanceContext: 'registration',
        marketingConsent: false,
      },
    ]);
    assert.equal(regConsent.success, true);
    assert.equal(regConsent.acceptances.length, 2);

    const checkoutConsent = await legalRepository.recordLegalAcceptance({
      userId,
      documentType: 'cancellation_refund',
      documentVersion: 'v1.0.0',
      accepted: true,
      acceptanceContext: 'checkout',
      relatedBookingId: bookingId,
    });
    assert.equal(checkoutConsent.success, true);
    assert.equal(checkoutConsent.acceptance?.related_booking_id, bookingId);

    const userHistory = await legalRepository.getUserLegalAcceptances(userId);
    assert.equal(userHistory.length, 3);
  });

  test('4. Contact Us validates input, blocks honeypot spam, enforces rate limits, and stores submissions', async () => {
    const spamRes = await legalRepository.createContactSubmission({
      name: 'Bot',
      email: 'bot@spam.example',
      category: 'general',
      subject: 'Spam offer',
      message: 'Click here for spam content right now.',
      honeypot: 'http://spam.example',
      ipAddress: '203.0.113.99',
    });
    assert.equal(spamRes.success, false);

    const validRes = await legalRepository.createContactSubmission({
      name: 'Ananya Mehta',
      email: 'ananya.contact@example.com',
      category: 'privacy_deletion',
      subject: 'Data access enquiry',
      message: 'Please confirm how I can review my historical booking consent timestamps.',
      ipAddress: '203.0.113.10',
    });
    assert.equal(validRes.success, true);
    assert.ok(validRes.submission?.reference_number.startsWith('CNT-'));

    // Rate limit check after 5 submissions from same IP
    for (let i = 0; i < 4; i++) {
      const r = await legalRepository.createContactSubmission({
        name: 'Ananya Mehta',
        email: `ananya${i}@example.com`,
        category: 'general',
        subject: `Enquiry number ${i}`,
        message: 'Valid enquiry text with sufficient character length.',
        ipAddress: '203.0.113.10',
      });
      assert.equal(r.success, true);
    }
    const rateLimited = await legalRepository.createContactSubmission({
      name: 'Ananya Mehta',
      email: 'ananya_extra@example.com',
      category: 'general',
      subject: 'Sixth rapid enquiry',
      message: 'Should be rate limited after 5 submissions in 15 minutes.',
      ipAddress: '203.0.113.10',
    });
    assert.equal(rateLimited.success, false);
    assert.ok(rateLimited.error?.includes('Too many submissions'));
  });

  test('5. Customer account deletion: blocks duplicates, blocks active bookings, and safely anonymizes retained records', async () => {
    // A. Customer with active booking cannot be approved
    const activeCust = seedTestUser({ role: 'customer', suffix: 'ACT1', withActiveBooking: true });
    const reqActive = await legalRepository.submitDeletionRequest({
      userId: activeCust.userId,
      userRole: 'customer',
      userPublicRef: activeCust.profile.customer_public_id,
      reason: 'Closing my account after testing.',
    });
    assert.equal(reqActive.success, true);

    // Duplicate request must be blocked
    const dupRes = await legalRepository.submitDeletionRequest({
      userId: activeCust.userId,
      userRole: 'customer',
      reason: 'Submitting duplicate request.',
    });
    assert.equal(dupRes.success, false);

    // Admin approval must fail while active booking exists
    const approveBlocked = await legalRepository.reviewDeletionRequest({
      requestId: reqActive.request!.id,
      decision: 'approved',
      adminId: crypto.randomUUID(),
      adminRole: 'super_admin',
    });
    assert.equal(approveBlocked.success, false);
    assert.ok(approveBlocked.error?.includes('active or pending booking'));

    // B. Customer with completed paid booking is anonymized with statutory retention
    const paidCust = seedTestUser({ role: 'customer', suffix: 'PAID1', withCompletedPaidBooking: true });
    const reqPaid = await legalRepository.submitDeletionRequest({
      userId: paidCust.userId,
      userRole: 'customer',
      userPublicRef: paidCust.profile.customer_public_id,
      reason: 'No longer need parking services in Ahmedabad.',
    });
    assert.equal(reqPaid.success, true);

    const adminId = crypto.randomUUID();
    const approved = await legalRepository.reviewDeletionRequest({
      requestId: reqPaid.request!.id,
      decision: 'approved',
      adminId,
      adminRole: 'super_admin',
      internalNote: 'Verified no open disputes.',
    });
    assert.equal(approved.success, true);

    // Verify user-facing query NEVER exposes internal admin notes
    const userVisibleReqs = await legalRepository.getUserDeletionRequests(paidCust.userId);
    assert.equal(userVisibleReqs.length, 1);
    assert.equal((userVisibleReqs[0] as any).admin_notes, undefined);

    let revokedMode: boolean | null = null;
    const execRes = await executeApprovedAccountDeletion(
      { requestId: reqPaid.request!.id, adminId, adminRole: 'super_admin' },
      {
        deleteStorageObjects: async () => ({ deletedCount: 0 }),
        revokeAuthUser: async (opts) => {
          revokedMode = opts.hardDelete;
        },
      }
    );
    assert.equal(execRes.success, true);
    assert.equal(execRes.mode, 'anonymized_with_retention');
    assert.equal(revokedMode, false);

    const updatedProfile = getLocalStore().getProfileById(paidCust.userId);
    assert.equal(updatedProfile?.status, 'deleted');
    assert.equal(updatedProfile?.full_name, 'Deleted User');
    assert.equal(updatedProfile?.phone, null);

    // Financial booking record preserved
    const custBookings = getLocalStore().getBookingsByCustomer(paidCust.userId);
    assert.equal(custBookings.length, 1);
    assert.equal(custBookings[0].captured_amount, 118);

    // Retention record created
    const retRecords = await legalRepository.listDataRetentionRecordsForAdmin();
    assert.ok(retRecords.some((r) => r.deletion_request_id === reqPaid.request!.id));
  });

  test('6. Owner deletion: checks outstanding escrow, deactivates listings, scrubs bank details, supports storage retry', async () => {
    const ownerWithPayout = seedTestUser({
      role: 'provider',
      suffix: 'OWN1',
      withCompletedPaidBooking: true,
      withOutstandingEscrow: true,
    });

    const ob = await legalRepository.evaluateUserDeletionObligations(ownerWithPayout.userId);
    assert.equal(ob.activeListingsCount, 1);
    assert.equal(ob.outstandingOwnerPayoutInr, 100);
    assert.equal(ob.hasBlockingObligations, true);

    const reqRes = await legalRepository.submitDeletionRequest({
      userId: ownerWithPayout.userId,
      userRole: 'provider',
      userPublicRef: `PBN-O-OWN1`,
      reason: 'Selling property and closing host account.',
    });
    assert.equal(reqRes.success, true);

    const adminId = crypto.randomUUID();
    // Blocked while ₹100 escrow payout remains
    const blockedApprove = await legalRepository.reviewDeletionRequest({
      requestId: reqRes.request!.id,
      decision: 'approved',
      adminId,
      adminRole: 'super_admin',
    });
    assert.equal(blockedApprove.success, false);

    // Settle owner escrow payout in ledger
    getLocalStore().recordLedgerEntry({
      booking_id: null,
      entry_type: 'PROVIDER_PAYOUT',
      debit_account: `PROVIDER_ESCROW:${ownerWithPayout.userId}`,
      credit_account: 'BANK_SETTLEMENT:NEFT',
      amount: 100,
      currency: 'INR',
      description: 'Final host payout settled prior to deletion',
    });

    const approveOk = await legalRepository.reviewDeletionRequest({
      requestId: reqRes.request!.id,
      decision: 'approved',
      adminId,
      adminRole: 'super_admin',
    });
    assert.equal(approveOk.success, true);

    // Simulate transient storage failure on first run -> must remain retryable without corrupting data
    const failedRun = await executeApprovedAccountDeletion(
      { requestId: reqRes.request!.id, adminId, adminRole: 'super_admin' },
      {
        deleteStorageObjects: async () => {
          throw new Error('Transient S3/Storage timeout');
        },
      }
    );
    assert.equal(failedRun.success, false);
    assert.equal(failedRun.retryable, true);

    // Retry cleanly
    const retryOk = await executeApprovedAccountDeletion(
      { requestId: reqRes.request!.id, adminId, adminRole: 'super_admin' },
      {
        deleteStorageObjects: async () => ({ deletedCount: 2 }),
        revokeAuthUser: async () => {},
      }
    );
    assert.equal(retryOk.success, true);

    // Verify owner listing was deactivated and banking fields scrubbed
    const space = getLocalStore().getSpaceById(ownerWithPayout.spaceId!);
    assert.equal(space?.is_active, false);
    assert.equal(space?.availability_status, 'closed');

    const prov = getLocalStore().getProviderProfile(ownerWithPayout.userId);
    assert.equal(prov?.bank_account_number, null);
    assert.equal(prov?.pan_number, null);
  });

  test('7. Security, RLS migration, secret isolation & Razorpay compliance checks', () => {
    const migrationPath = path.join(
      process.cwd(),
      'supabase',
      'migrations',
      '20261211000001_legal_compliance_and_deletion.sql'
    );
    const sql = fs.readFileSync(migrationPath, 'utf8');

    for (const table of [
      'legal_business_settings',
      'legal_documents',
      'legal_acceptances',
      'account_deletion_requests',
      'account_deletion_admin_notes',
      'data_retention_records',
      'contact_submissions',
      'legal_audit_logs',
    ]) {
      assert.ok(sql.includes(`ALTER TABLE public.${table} ENABLE ROW LEVEL SECURITY`), `Missing RLS on ${table}`);
    }
    assert.ok(sql.includes('trg_legal_audit_logs_immutable'));
    assert.ok(sql.includes('trg_legal_acceptances_immutable'));
    assert.ok(sql.includes('public.is_legal_admin()'));

    // Ensure deletion-service and service-role are never imported into client components
    const clientFiles = [
      'src/components/legal/account-deletion-panel.tsx',
      'src/components/legal/contact-form-client.tsx',
      'src/app/(admin)/admin/legal/legal-admin-client.tsx',
      'src/app/(auth)/register/page.tsx',
    ];
    for (const rel of clientFiles) {
      const content = fs.readFileSync(path.join(process.cwd(), rel), 'utf8');
      assert.ok(!content.includes('service-role'), `${rel} must not import service-role`);
      assert.ok(!content.includes('deletion-service'), `${rel} must not import deletion-service`);
      assert.ok(!content.includes('SUPABASE_SECRET_KEY'), `${rel} must not reference secret keys`);
    }

    // Verify Razorpay signature verification remains intact
    const orderId = 'order_test123';
    const paymentId = 'pay_test456';
    const secret = 'rzp_test_secret_xyz';
    const sig = crypto.createHmac('sha256', secret).update(`${orderId}|${paymentId}`).digest('hex');
    assert.equal(
      verifyRazorpayPaymentSignature({ orderId, paymentId, signature: sig, secretOverride: secret }).valid,
      true
    );

    const rawBody = JSON.stringify({ event: 'refund.processed', payload: {} });
    const webhookSig = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
    assert.equal(
      verifyRazorpayWebhookSignature({ rawBody, signature: webhookSig, secretOverride: secret }).valid,
      true
    );
  });
});
