import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { getLocalStore } from '../src/lib/store/marketplace-store';
import { messagingRepo } from '../src/lib/messaging/messaging-repository';
import { canUserReceiveEvent, realtimeBus, RealtimePortalEvent } from '../src/lib/realtime/event-bus';
import { Booking, ParkingSpace, Profile, ProviderProfile } from '../src/types/database';

function setupMessagingFixture() {
  const store = getLocalStore();
  const tag = crypto.randomBytes(3).toString('hex');
  const customerId = crypto.randomUUID();
  const otherCustomerId = crypto.randomUUID();
  const ownerId = crypto.randomUUID();
  const spaceId = crypto.randomUUID();

  const cust: Profile = {
    id: customerId,
    customer_public_id: `PBN-C-${tag.toUpperCase()}`,
    full_name: 'Rohan Desai',
    email: `rohan-${tag}@parkbnb.in`,
    phone: '9825011223',
    phone_verified: true,
    role: 'customer',
    status: 'active',
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
  const stranger: Profile = {
    id: otherCustomerId,
    customer_public_id: `PBN-C-STR${tag.toUpperCase()}`,
    full_name: 'Stranger User',
    email: `stranger-${tag}@parkbnb.in`,
    phone_verified: true,
    role: 'customer',
    status: 'active',
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
  const owner: Profile = {
    id: ownerId,
    customer_public_id: `PBN-O-${tag.toUpperCase()}`,
    full_name: 'Kiran Patel',
    email: `kiran-${tag}@parkbnb.in`,
    phone_verified: true,
    role: 'provider',
    status: 'active',
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
  const provider: ProviderProfile = {
    id: ownerId,
    owner_public_id: `PBN-O-${tag.toUpperCase()}`,
    business_name: 'Patel Arcade Parking',
    provider_type: 'commercial_operator',
    verification_status: 'approved',
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };

  store.createProfile(cust, false);
  store.createProfile(stranger, false);
  store.createProfile(owner, false);
  store.saveProviderProfile(provider, false);

  const space: ParkingSpace = {
    id: spaceId,
    space_public_id: `PBN-S-${tag.toUpperCase()}`,
    owner_public_id: provider.owner_public_id,
    property_id: crypto.randomUUID(),
    provider_id: ownerId,
    identifier: `M-${tag.toUpperCase()}`,
    title: `Chat Test Plaza ${tag}`,
    parking_type: 'covered',
    hourly_rate: 80,
    min_duration_hours: 1,
    max_duration_hours: 24,
    status: 'approved',
    is_active: true,
    availability_status: 'open',
    security_features: ['cctv'],
    has_ev_charging: false,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
  store.createSpace(space, false);

  return { store, customerId, otherCustomerId, ownerId, spaceId, space, cust, provider };
}

describe('ParkBnB Direct Customer <-> Owner Messaging System', () => {
  it('1. Blocks unauthenticated visitors and logged-in users who have NOT booked (including unpaid hold_pending)', async () => {
    const { store, customerId, otherCustomerId, ownerId, spaceId } = setupMessagingFixture();

    // Unauthenticated visitor
    const anonElig = await messagingRepo.getSpaceMessagingEligibility(spaceId, null);
    assert.equal(anonElig.isAuthenticated, false);
    assert.equal(anonElig.canMessage, false);
    assert.equal(anonElig.reason, 'LOGIN_REQUIRED');

    // Logged in without booking
    const noBookingElig = await messagingRepo.getSpaceMessagingEligibility(spaceId, otherCustomerId);
    assert.equal(noBookingElig.isAuthenticated, true);
    assert.equal(noBookingElig.canMessage, false);
    assert.equal(noBookingElig.reason, 'BOOKING_REQUIRED');

    // Unpaid hold_pending booking does NOT enable messaging
    const holdBooking: Booking = {
      id: crypto.randomUUID(),
      booking_reference: 'PKB-HOLD-MSG',
      space_id: spaceId,
      customer_id: customerId,
      provider_id: ownerId,
      vehicle_id: crypto.randomUUID(),
      start_time: new Date(Date.now() + 3600_000).toISOString(),
      end_time: new Date(Date.now() + 7200_000).toISOString(),
      status: 'hold_pending',
      total_hours: 1,
      base_amount: 80,
      platform_fee: 12,
      tax_amount: 2.16,
      total_amount: 94.16,
      provider_payout_amount: 80,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    store.createBooking(holdBooking, false);

    const holdElig = await messagingRepo.getSpaceMessagingEligibility(spaceId, customerId);
    assert.equal(holdElig.canMessage, false);
    assert.equal(holdElig.reason, 'BOOKING_REQUIRED');

    const blockedSend = await messagingRepo.sendDirectMessage({
      bookingId: holdBooking.id,
      senderId: customerId,
      senderRole: 'customer',
      body: 'Hello host, testing unpaid hold bypass',
    });
    assert.equal(blockedSend.success, false);
    assert.ok(blockedSend.error?.toLowerCase().includes('book'));
  });

  it('2. Unlocks bidirectional Customer <-> Owner direct messaging once booked, updates unread counts, preserves customer privacy & emits scoped realtime events', async () => {
    const { store, customerId, otherCustomerId, ownerId, spaceId, space, cust } = setupMessagingFixture();

    const booking: Booking = {
      id: crypto.randomUUID(),
      booking_reference: `PKB-CHAT-${crypto.randomBytes(2).toString('hex').toUpperCase()}`,
      booking_customer_reference: 'PBN-REF-CHAT1',
      customer_display_name: 'Rohan D.',
      customer_public_id: cust.customer_public_id,
      owner_public_id: space.owner_public_id,
      space_id: spaceId,
      customer_id: customerId,
      provider_id: ownerId,
      vehicle_id: crypto.randomUUID(),
      start_time: new Date(Date.now() + 1800_000).toISOString(),
      end_time: new Date(Date.now() + 7200_000).toISOString(),
      status: 'confirmed',
      total_hours: 2,
      base_amount: 160,
      platform_fee: 24,
      tax_amount: 4.32,
      total_amount: 188.32,
      provider_payout_amount: 160,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      space,
    };
    store.createBooking(booking, false);

    // 1. Space eligibility now enabled for logged-in customer who booked
    const elig = await messagingRepo.getSpaceMessagingEligibility(spaceId, customerId);
    assert.equal(elig.isAuthenticated, true);
    assert.equal(elig.canMessage, true);
    assert.equal(elig.reason, 'ELIGIBLE');
    assert.equal(elig.latestBookingId, booking.id);

    // 2. Capture realtime events to confirm scoped delivery
    const ownerEvents: RealtimePortalEvent[] = [];
    const strangerEvents: RealtimePortalEvent[] = [];
    const unsub = realtimeBus.subscribe((evt) => {
      if (evt.domain !== 'message') return;
      if (canUserReceiveEvent(evt, ownerId, 'provider')) ownerEvents.push(evt);
      if (canUserReceiveEvent(evt, otherCustomerId, 'customer')) strangerEvents.push(evt);
    });

    // 3. Customer sends first message
    const custSend = await messagingRepo.sendDirectMessage({
      bookingId: booking.id,
      senderId: customerId,
      senderRole: 'customer',
      body: 'Hi, I will arrive near the main gate around 10:15 AM.',
    });
    assert.equal(custSend.success, true);
    assert.ok(custSend.message);
    assert.equal(custSend.conversation?.provider_unread_count, 1);

    unsub();
    assert.ok(ownerEvents.some((e) => e.bookingId === booking.id && e.action === 'NEW_MESSAGE'));
    assert.equal(strangerEvents.length, 0);

    // 4. Owner inbox lists conversation with privacy-shielded identity (no raw email/phone leaked)
    const ownerInbox = await messagingRepo.listUserConversations(ownerId, 'provider');
    const threadView = ownerInbox.conversations.find((c) => c.booking_id === booking.id);
    assert.ok(threadView);
    assert.equal(threadView.unread_count, 1);
    assert.equal(threadView.counterpart_name, 'Rohan D.');
    assert.equal(JSON.stringify(threadView).includes(cust.email!), false);
    assert.equal(JSON.stringify(threadView).includes(cust.phone!), false);

    // 5. Owner opens thread (marks read) and sends reply
    const ownerThread = await messagingRepo.getConversationMessages({
      bookingId: booking.id,
      viewerId: ownerId,
      viewerRole: 'provider',
      markRead: true,
    });
    assert.equal(ownerThread.allowed, true);
    assert.equal(ownerThread.messages.length, 1);

    const hostReply = await messagingRepo.sendDirectMessage({
      bookingId: booking.id,
      senderId: ownerId,
      senderRole: 'provider',
      body: 'Welcome! Gate security already has your slot ID ready.',
    });
    assert.equal(hostReply.success, true);
    assert.equal(hostReply.conversation?.customer_unread_count, 1);

    // 6. Customer reads reply
    const custThread = await messagingRepo.getConversationMessages({
      bookingId: booking.id,
      viewerId: customerId,
      viewerRole: 'customer',
      markRead: true,
    });
    assert.equal(custThread.allowed, true);
    assert.equal(custThread.messages.length, 2);

    // 7. Third-party stranger cannot read or write to this conversation
    const strangerRead = await messagingRepo.getConversationMessages({
      bookingId: booking.id,
      viewerId: otherCustomerId,
      viewerRole: 'customer',
    });
    assert.equal(strangerRead.allowed, false);

    const strangerWrite = await messagingRepo.sendDirectMessage({
      bookingId: booking.id,
      senderId: otherCustomerId,
      senderRole: 'customer',
      body: 'Trying to snoop',
    });
    assert.equal(strangerWrite.success, false);
  });

  it('3. Migration file enforces RLS & realtime publication for booking_conversations and booking_messages', () => {
    const sql = fs.readFileSync(
      path.join(process.cwd(), 'supabase/migrations/20261210000002_direct_messaging.sql'),
      'utf8'
    );
    assert.ok(sql.includes('CREATE TABLE IF NOT EXISTS public.booking_conversations'));
    assert.ok(sql.includes('CREATE TABLE IF NOT EXISTS public.booking_messages'));
    assert.ok(sql.includes('ENABLE ROW LEVEL SECURITY'));
    assert.ok(sql.includes('ALTER PUBLICATION supabase_realtime ADD TABLE'));
  });
});
