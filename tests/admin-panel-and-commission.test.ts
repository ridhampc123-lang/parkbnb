import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import fs from 'fs';
import { getLocalStore } from '../src/lib/store/marketplace-store';
import { repository } from '../src/lib/db/supabase-repository';
import { overstayRepo } from '../src/lib/overstay/overstay-repository';
import { ParkingSpace, Profile, ProviderProfile, Booking, SupportTicket } from '../src/types/database';

describe('ParkBnB Enterprise Admin Panel, Unmasked Operations & Commission Account Engine', () => {
  it('1. Applies admin-decided global & per-host custom commission rates and credits Admin Account', async () => {
    const store = getLocalStore();
    const prevSettings = store.getPlatformSettings();

    try {
      const ownerId = crypto.randomUUID();
      const customerId = crypto.randomUUID();
      const spaceId = crypto.randomUUID();

      const ownerProfile: Profile = {
        id: ownerId,
        full_name: 'Vikram Patel',
        email: 'vikram.owner@parkbnb.in',
        phone: '9825012345',
        phone_verified: true,
        role: 'provider',
        status: 'active',
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      const customerProfile: Profile = {
        id: customerId,
        customer_public_id: 'PBN-C-TST999',
        full_name: 'Neha Desai',
        email: 'neha.desai@parkbnb.in',
        phone: '9898012345',
        phone_verified: true,
        role: 'customer',
        status: 'active',
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      const provider: ProviderProfile = {
        id: ownerId,
        owner_public_id: 'PBN-O-TST999',
        provider_type: 'commercial_operator',
        verification_status: 'approved',
        commission_rate: 0.15,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };

      store.createProfile(ownerProfile);
      store.createProfile(customerProfile);
      store.saveProviderProfile(provider);

      const space: ParkingSpace = {
        id: spaceId,
        space_public_id: 'PBN-S-TST999',
        owner_public_id: provider.owner_public_id,
        property_id: crypto.randomUUID(),
        provider_id: ownerId,
        identifier: 'BAY-ADM-1',
        title: 'Commercial Admin Test Plaza',
        parking_type: 'covered',
        hourly_rate: 100,
        min_duration_hours: 1,
        max_duration_hours: 24,
        security_features: ['cctv'],
        has_ev_charging: true,
        status: 'approved',
        is_active: true,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      store.createSpace(space);

      // Admin updates global platform commission rate to 20%
      store.updatePlatformSettings({ platformCommissionRate: 0.2, gstRate: 0.18 }, 'admin@parkbnb.in');
      // Clear host override to test global 20%
      store.saveProviderProfile({ ...provider, commission_rate: null });
      const nowMs = Date.now();
      const start = new Date(nowMs + 3600_000).toISOString();
      const end = new Date(nowMs + 2 * 3600_000).toISOString();

      const globalPricing = await repository.calculatePricingWithPolicy(space, start, end);
      assert.equal(globalPricing.baseAmount, 100);
      assert.equal(globalPricing.platformFee, 20);
      assert.equal(globalPricing.taxAmount, 0);
      assert.equal(globalPricing.totalAmount, 100);
      assert.equal(globalPricing.providerPayoutAmount, 80);

      // Admin sets custom 10% commission for this specific host
      store.overrideHostCommission(ownerId, 0.1, 'finance@parkbnb.in');
      const customPricing = await repository.calculatePricingWithPolicy(space, start, end);
      assert.equal(customPricing.baseAmount, 100);
      assert.equal(customPricing.platformFee, 10);
      assert.equal(customPricing.taxAmount, 0);
      assert.equal(customPricing.totalAmount, 100);
      assert.equal(customPricing.providerPayoutAmount, 90);
    } finally {
      store.updatePlatformSettings(
        {
          platformCommissionRate: prevSettings.platformCommissionRate,
          gstRate: prevSettings.gstRate,
        },
        'test-restore'
      );
    }
  });

  it('2. Extension payments credit PLATFORM_COMMISSION to Admin Account & Admin Commission Settlement enforces available balance', async () => {
    const store = getLocalStore();
    const ownerId = crypto.randomUUID();
    const custId = crypto.randomUUID();
    const spaceId = crypto.randomUUID();

    store.saveProviderProfile({
      id: ownerId,
      owner_public_id: 'PBN-O-COMM02',
      provider_type: 'individual_residential',
      verification_status: 'approved',
      commission_rate: 0.15,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });
    store.createSpace({
      id: spaceId,
      space_public_id: 'PBN-S-COMM02',
      property_id: crypto.randomUUID(),
      provider_id: ownerId,
      identifier: 'BAY-EXT-1',
      title: 'Admin Revenue Space',
      parking_type: 'covered',
      hourly_rate: 100,
      min_duration_hours: 1,
      max_duration_hours: 24,
      security_features: [],
      has_ev_charging: false,
      status: 'approved',
      is_active: true,
      availability_status: 'open',
      availability_schedule_mode: 'every_day',
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });

    const baseNowMs = Date.now();
    const startMs = baseNowMs - 30 * 60_000;
    const endMs = baseNowMs + 30 * 60_000;
    const booking: Booking = {
      id: crypto.randomUUID(),
      booking_reference: `PKB-ADM-${crypto.randomBytes(2).toString('hex').toUpperCase()}`,
      space_id: spaceId,
      customer_id: custId,
      provider_id: ownerId,
      vehicle_id: crypto.randomUUID(),
      start_time: new Date(startMs).toISOString(),
      end_time: new Date(endMs).toISOString(),
      status: 'active',
      checkout_status: 'CHECKED_IN',
      occupancy_status: 'occupied',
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

    const beforeCommissionEntries = store
      .getLedgerEntries()
      .filter((e) => e.entry_type === 'PLATFORM_COMMISSION' && e.booking_id === booking.id).length;

    const extInit = await overstayRepo.initiateExtensionPayment({
      bookingId: booking.id,
      customerId: custId,
      additionalMinutes: 60,
    });
    assert.equal(extInit.success, true);

    const confirmRes = await overstayRepo.confirmExtensionPayment({
      extensionId: extInit.extension!.id,
      paymentId: `pay_ext_${crypto.randomBytes(4).toString('hex')}`,
    });
    assert.equal(confirmRes.success, true);

    const afterCommissionEntries = store
      .getLedgerEntries()
      .filter((e) => e.entry_type === 'PLATFORM_COMMISSION' && e.booking_id === booking.id);
    assert.equal(afterCommissionEntries.length, beforeCommissionEntries + 1);
    assert.equal(afterCommissionEntries[0].credit_account, 'PLATFORM_REVENUE');

    // Admin settles part of earned commission into Admin Account
    const summaryBefore = store.getAdminCommissionSummary();
    assert.ok(summaryBefore.adminAccountBalance >= afterCommissionEntries[0].amount);

    const settleAmount = Math.min(10, summaryBefore.adminAccountBalance);
    const settled = store.settleAdminCommission({
      amount: settleAmount,
      method: 'NEFT',
      destinationAccount: 'HDFC-TREASURY-01',
      operatorEmail: 'finance@parkbnb.in',
    });
    assert.equal(settled.entry.debit_account, 'PLATFORM_REVENUE');
    assert.equal(settled.entry.credit_account, 'ADMIN_BANK_SETTLEMENT:NEFT');

    const summaryAfter = store.getAdminCommissionSummary();
    assert.equal(
      summaryAfter.adminAccountSettled,
      Math.round((summaryBefore.adminAccountSettled + settleAmount) * 100) / 100
    );

    // Overdraft beyond available admin balance must throw cleanly
    assert.throws(() => {
      store.settleAdminCommission({
        amount: summaryAfter.adminAccountBalance + 50000,
        method: 'NEFT',
        destinationAccount: 'HDFC-TREASURY-01',
        operatorEmail: 'finance@parkbnb.in',
      });
    }, /Insufficient available Admin Commission balance/i);
  });

  it('3. Admin User Directory, Host Directory, Bookings & Detail Pages display unmasked data (no *** / **** hiding) and detail routes exist', () => {
    const usersClient = fs.readFileSync('src/app/(admin)/admin/users/customer-management-client.tsx', 'utf8');
    const hostsClient = fs.readFileSync('src/app/(admin)/admin/hosts/host-management-client.tsx', 'utf8');
    const bookingsClient = fs.readFileSync('src/app/(admin)/admin/bookings/bookings-client.tsx', 'utf8');

    // No character-hiding masks inside Admin Users / Hosts client components
    assert.equal(usersClient.includes("***@"), false);
    assert.equal(usersClient.includes("****"), false);
    assert.equal(hostsClient.includes("••••"), false);

    // Dedicated detail pages exist for Spaces, Users, Hosts, and Payments
    assert.equal(fs.existsSync('src/app/(admin)/admin/listings/[id]/page.tsx'), true);
    assert.equal(fs.existsSync('src/app/(admin)/admin/users/[id]/page.tsx'), true);
    assert.equal(fs.existsSync('src/app/(admin)/admin/hosts/[id]/page.tsx'), true);
    assert.equal(fs.existsSync('src/app/(admin)/admin/payments/payments-client.tsx'), true);
    assert.ok(bookingsClient.includes('/admin/users/'));
    assert.ok(bookingsClient.includes('/admin/listings/'));
    assert.ok(bookingsClient.includes('/admin/hosts/'));
  });

  it('4. Admin issue resolution updates ticket status & messages cleanly', async () => {
    const store = getLocalStore();
    const ticket: SupportTicket = store.createSupportTicket({
      ticket_number: `TKT-ADM-${crypto.randomBytes(2).toString('hex').toUpperCase()}`,
      user_id: crypto.randomUUID(),
      subject: 'Gate access blocked on arrival',
      category: 'gate_access_denial',
      priority: 'high',
      status: 'open',
      messages: [{ sender_role: 'customer', body: 'Guard could not open gate', created_at: new Date().toISOString() }],
    });

    const updated = await repository.updateSupportTicket(ticket.id, {
      status: 'resolved',
      internal_notes: 'Verified and resolved by admin operations',
      messages: [
        ...(ticket.messages || []),
        { sender_role: 'admin', body: 'Resolved with host and refund issued', created_at: new Date().toISOString() },
      ],
    });
    assert.equal(updated?.status, 'resolved');
    assert.equal(updated?.messages?.length, 2);
  });

  it('5. Creating support ticket stores ticket & description message for both user and admin views', async () => {
    const userId = crypto.randomUUID();
    const ticketId = crypto.randomUUID();
    const ticketNum = `TKT-SUP-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
    const now = new Date().toISOString();

    const created = await repository.createSupportTicket({
      id: ticketId,
      ticket_number: ticketNum,
      user_id: userId,
      subject: 'Unable to enter basement barrier',
      category: 'access_denied',
      priority: 'urgent',
      status: 'open',
      messages: [
        {
          id: crypto.randomUUID(),
          sender_id: userId,
          sender_role: 'customer',
          body: 'Security barrier requires host PIN.',
          created_at: now,
        },
      ],
      created_at: now,
      updated_at: now,
    });

    assert.equal(created.ticket_number, ticketNum);
    assert.equal(created.messages?.length, 1);

    const userTickets = await repository.getSupportTicketsByUser(userId);
    const adminTickets = await repository.getAllTickets();
    assert.ok(userTickets.some((t) => t.id === created.id && t.ticket_number === ticketNum));
    assert.ok(adminTickets.some((t) => t.id === created.id && t.ticket_number === ticketNum));
  });

  it('6. Admin openDisputes metric does not fall back to localMetrics when Supabase count is 0', async () => {
    const fs = await import('fs');
    const path = await import('path');
    const repoSource = fs.readFileSync(
      path.join(process.cwd(), 'src/lib/db/supabase-repository.ts'),
      'utf8'
    );
    assert.ok(!repoSource.includes('Number(ticketCount || 0) || localMetrics.openDisputes'));
    assert.ok(!repoSource.includes('Number(openCancelCount || 0) || localMetrics.refundRequests'));
    assert.ok(!repoSource.includes('Number(totalTicketsCount || 0) || localMetrics.supportTickets'));
    assert.ok(repoSource.includes('!ticketError && ticketCount !== null && ticketCount !== undefined'));
  });
});
