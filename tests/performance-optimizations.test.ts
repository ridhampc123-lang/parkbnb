import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { getLocalStore } from '../src/lib/store/marketplace-store';
import { availabilityRepo } from '../src/lib/availability/availability-repository';
import { repository } from '../src/lib/db/supabase-repository';
import { notificationService } from '../src/lib/notifications/notification-service';
import { ParkingSpace } from '../src/types/database';

describe('ParkBnB Performance & Scalability Regression Suite', () => {
  it('1. evaluateBatchSpaces returns accurate per-space availability without bypassing closed/booked guards', async () => {
    const store = getLocalStore();
    const ownerId = crypto.randomUUID();
    const customerId = crypto.randomUUID();
    const openSpaceId = crypto.randomUUID();
    const closedSpaceId = crypto.randomUUID();
    const bookedSpaceId = crypto.randomUUID();

    const makeSpace = (id: string, availability_status: 'open' | 'closed'): ParkingSpace => ({
      id,
      space_public_id: `PBN-S-${id.slice(0, 6).toUpperCase()}`,
      property_id: crypto.randomUUID(),
      provider_id: ownerId,
      identifier: `B-${id.slice(0, 4)}`,
      title: `Batch Space ${id.slice(0, 4)}`,
      parking_type: 'covered',
      hourly_rate: 50,
      min_duration_hours: 1,
      max_duration_hours: 24,
      status: 'approved',
      is_active: true,
      availability_status,
      availability_schedule_mode: 'every_day',
      availability_timezone: 'Asia/Kolkata',
      security_features: ['cctv'],
      has_ev_charging: false,
      vehicle_types: ['car_sedan'],
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });

    store.saveProviderProfile(
      {
        id: ownerId,
        owner_public_id: `PBN-O-${ownerId.slice(0, 6).toUpperCase()}`,
        provider_type: 'individual_residential',
        verification_status: 'approved',
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
      false
    );

    store.createSpace(makeSpace(openSpaceId, 'open'), false);
    store.createSpace(makeSpace(closedSpaceId, 'closed'), false);
    store.createSpace(makeSpace(bookedSpaceId, 'open'), false);

    const startIso = new Date(Date.now() + 2 * 60 * 60_000).toISOString();
    const endIso = new Date(Date.now() + 4 * 60 * 60_000).toISOString();

    store.createBooking(
      {
        id: crypto.randomUUID(),
        booking_reference: `PKB-PERF-${crypto.randomBytes(2).toString('hex').toUpperCase()}`,
        space_id: bookedSpaceId,
        customer_id: customerId,
        provider_id: ownerId,
        vehicle_id: crypto.randomUUID(),
        start_time: startIso,
        end_time: endIso,
        status: 'confirmed',
        total_hours: 2,
        base_amount: 100,
        platform_fee: 15,
        tax_amount: 2.7,
        total_amount: 117.7,
        provider_payout_amount: 100,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
      false
    );

    const batch = await availabilityRepo.evaluateBatchSpaces(
      [openSpaceId, closedSpaceId, bookedSpaceId],
      startIso,
      endIso,
      'car_sedan'
    );

    assert.equal(batch[openSpaceId]?.available, true);
    assert.equal(batch[closedSpaceId]?.available, false);
    assert.equal(batch[bookedSpaceId]?.available, false);
  });

  it('2. getAdminMetricsMultiWindow matches single-window getAdminMetrics across all windows', async () => {
    const [multi, singleAll] = await Promise.all([
      repository.getAdminMetricsMultiWindow(),
      repository.getAdminMetrics(),
    ]);

    assert.equal(multi.all.totalBookings, singleAll.totalBookings);
    assert.equal(multi.all.totalListings, singleAll.totalListings);
    assert.equal(multi.all.paymentTotals, singleAll.paymentTotals);
    assert.ok(multi.today.totalBookings <= multi['7days'].totalBookings);
    assert.ok(multi['7days'].totalBookings <= multi['30days'].totalBookings);
    assert.ok(multi['30days'].totalBookings <= multi.all.totalBookings);
  });

  it('3. Notification service enforces unreadOnly filtering and 7-day automatic retention cleanup', async () => {
    const store = getLocalStore();
    const userId = crypto.randomUUID();
    const oldDate = new Date(Date.now() - 9 * 24 * 60 * 60_000).toISOString();
    const recentDate = new Date().toISOString();

    store.saveNotificationRecord({
      id: crypto.randomUUID(),
      user_id: userId,
      recipient_role: 'customer',
      event_type: 'BOOKING_CONFIRMED',
      title: 'Old Notification (>7d)',
      message: 'Should be purged automatically',
      is_read: false,
      created_at: oldDate,
    });

    const readId = crypto.randomUUID();
    store.saveNotificationRecord({
      id: readId,
      user_id: userId,
      recipient_role: 'customer',
      event_type: 'BOOKING_CONFIRMED',
      title: 'Read Recent Notification',
      message: 'Already read',
      is_read: true,
      read_at: recentDate,
      created_at: recentDate,
    });

    const unreadId = crypto.randomUUID();
    store.saveNotificationRecord({
      id: unreadId,
      user_id: userId,
      recipient_role: 'customer',
      event_type: 'BOOKING_CONFIRMED',
      title: 'Unread Recent Notification',
      message: 'Should remain visible in popup',
      is_read: false,
      created_at: recentDate,
    });

    const unreadOnly = await notificationService.getUserNotifications(userId, 20, { unreadOnly: true });
    assert.equal(unreadOnly.notifications.length, 1);
    assert.equal(unreadOnly.notifications[0].id, unreadId);
    assert.equal(unreadOnly.unreadCount, 1);

    // Add another >7d record and verify explicit cleanupOldNotifications(7) deletes it
    store.saveNotificationRecord({
      id: crypto.randomUUID(),
      user_id: userId,
      recipient_role: 'customer',
      event_type: 'BOOKING_CONFIRMED',
      title: 'Second Old Notification (>7d)',
      message: 'Should be purged explicitly',
      is_read: false,
      created_at: oldDate,
    });
    const purged = await notificationService.cleanupOldNotifications(7);
    assert.ok(purged.deletedCount >= 1);

    const allRemaining = await notificationService.getUserNotifications(userId, 20);
    assert.equal(allRemaining.notifications.length, 2);
  });

  it('4. Performance migration and shared SSE/batching optimizations are present in codebase', () => {
    const idxSql = fs.readFileSync(
      path.join(process.cwd(), 'supabase/migrations/20261217000002_performance_indexes.sql'),
      'utf8'
    );
    const notifSql = fs.readFileSync(
      path.join(process.cwd(), 'supabase/migrations/20261217000001_notifications_7d_retention.sql'),
      'utf8'
    );
    const availRepo = fs.readFileSync(
      path.join(process.cwd(), 'src/lib/availability/availability-repository.ts'),
      'utf8'
    );
    const portalSync = fs.readFileSync(
      path.join(process.cwd(), 'src/lib/realtime/use-portal-sync.ts'),
      'utf8'
    );

    assert.ok(idxSql.includes('idx_parking_spaces_property_status_active'));
    assert.ok(idxSql.includes('idx_properties_city_lower'));
    assert.ok(notifSql.includes('cleanup_expired_notifications'));
    assert.ok(availRepo.includes("in('space_id', uniqueValidIds)"));
    assert.ok(portalSync.includes('acquireSharedPortalEventSource'));
  });
});
