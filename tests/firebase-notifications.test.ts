import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import fs from 'fs';
import { getLocalStore } from '../src/lib/store/marketplace-store';
import { notificationService } from '../src/lib/notifications/notification-service';
import { buildFcmV1Payload, sendFcmV1PushMessage } from '../src/lib/notifications/fcm-v1';
import { overstayRepo } from '../src/lib/overstay/overstay-repository';
import { Booking, ParkingSpace, Profile, ProviderProfile } from '../src/types/database';

function setupNotificationFixture() {
  const store = getLocalStore();
  const suffix = crypto.randomBytes(3).toString('hex');
  const customerId = crypto.randomUUID();
  const ownerId = crypto.randomUUID();
  const adminId = crypto.randomUUID();
  const spaceId = crypto.randomUUID();
  const propertyId = crypto.randomUUID();

  const ownerProfile: Profile = {
    id: ownerId,
    full_name: 'Owner Test',
    email: `owner-${suffix}@parkbnb.in`,
    phone: '9825099999',
    phone_verified: true,
    role: 'provider',
    status: 'active',
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
  const customerProfile: Profile = {
    id: customerId,
    customer_public_id: `PBN-C-${suffix.toUpperCase()}`,
    full_name: 'Driver Test',
    email: `driver-${suffix}@parkbnb.in`,
    phone: '9876599999',
    phone_verified: true,
    role: 'customer',
    status: 'active',
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
  const adminProfile: Profile = {
    id: adminId,
    full_name: 'Ops Admin',
    email: `admin-${suffix}@parkbnb.in`,
    phone_verified: true,
    role: 'admin',
    status: 'active',
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };

  store.createProfile(ownerProfile);
  store.createProfile(customerProfile);
  store.createProfile(adminProfile);

  const prov: ProviderProfile = {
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
  store.saveProviderProfile(prov);

  const space: ParkingSpace = {
    id: spaceId,
    space_public_id: `PBN-S-${suffix.toUpperCase()}`,
    property_id: propertyId,
    provider_id: ownerId,
    identifier: `BAY-${suffix.toUpperCase()}`,
    title: `Test Covered Bay ${suffix}`,
    parking_type: 'covered',
    hourly_rate: 80,
    min_duration_hours: 1,
    max_duration_hours: 24,
    status: 'approved',
    is_active: true,
    availability_status: 'open',
    security_features: ['cctv'],
    has_ev_charging: false,
    vehicle_types: ['car_sedan'],
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
  store.createSpace(space);

  const createConfirmedBooking = (startMs: number, endMs: number): Booking => {
    const id = crypto.randomUUID();
    const booking: Booking = {
      id,
      booking_reference: `PKB-NTF-${crypto.randomBytes(2).toString('hex').toUpperCase()}`,
      booking_customer_reference: `PBN-REF-${suffix.toUpperCase()}`,
      customer_display_name: 'Driver T.',
      space_id: spaceId,
      customer_id: customerId,
      provider_id: ownerId,
      vehicle_id: crypto.randomUUID(),
      start_time: new Date(startMs).toISOString(),
      end_time: new Date(endMs).toISOString(),
      scheduled_start_at: new Date(startMs).toISOString(),
      scheduled_end_at: new Date(endMs).toISOString(),
      status: 'confirmed',
      checkout_status: 'CONFIRMED',
      occupancy_status: 'reserved',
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
    store.createBooking(booking);
    return booking;
  };

  return { store, customerId, ownerId, adminId, spaceId, createConfirmedBooking };
}

describe('Firebase Cloud Messaging (FCM HTTP v1) + Supabase Realtime Notification System', () => {
  it('1. Builds privacy-safe FCM HTTP v1 Web, Android, and iOS payloads without private PII', () => {
    const payload = buildFcmV1Payload({
      token: 'fcm_device_token_abcdef123456',
      title: 'Checkout Reminder',
      body: 'Your parking reservation PKB-123 ends in 10 minutes.',
      eventType: 'CHECKOUT_REMINDER_10M',
      bookingId: 'bk-123',
      notificationId: 'ntf-123',
      link: '/account/bookings/bk-123',
    }) as any;

    assert.equal(payload.message.token, 'fcm_device_token_abcdef123456');
    assert.equal(payload.message.webpush.fcm_options.link, '/account/bookings/bk-123');
    assert.equal(payload.message.android.priority, 'HIGH');
    assert.equal(payload.message.apns.headers['apns-priority'], '10');
    const serialized = JSON.stringify(payload);
    assert.ok(!serialized.includes('@'));
  });

  it('2. Honestly reports FCM_SERVICE_ACCOUNT_MISSING when server credentials are unset (no fake success)', async () => {
    const prevEmail = process.env.FIREBASE_CLIENT_EMAIL;
    const prevKey = process.env.FIREBASE_PRIVATE_KEY;
    const prevJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
    delete process.env.FIREBASE_CLIENT_EMAIL;
    delete process.env.FIREBASE_PRIVATE_KEY;
    delete process.env.FIREBASE_SERVICE_ACCOUNT_JSON;

    try {
      const res = await sendFcmV1PushMessage({
        token: 'fcm_valid_looking_token_1234567890',
        title: 'Test',
        body: 'Test body',
        eventType: 'BOOKING_CONFIRMED',
      });
      assert.equal(res.ok, false);
      assert.equal(res.errorCode, 'FCM_SERVICE_ACCOUNT_MISSING');
    } finally {
      if (prevEmail) process.env.FIREBASE_CLIENT_EMAIL = prevEmail;
      if (prevKey) process.env.FIREBASE_PRIVATE_KEY = prevKey;
      if (prevJson) process.env.FIREBASE_SERVICE_ACCOUNT_JSON = prevJson;
    }
  });

  it('3. Supports multiple devices per user, records real FCM delivery IDs, and prevents duplicate sends', async () => {
    const f = setupNotificationFixture();

    await notificationService.registerDeviceToken({
      userId: f.customerId,
      fcmToken: 'fcm_web_chrome_token_111111111',
      platform: 'web',
      deviceName: 'Desktop Chrome',
    });
    await notificationService.registerDeviceToken({
      userId: f.customerId,
      fcmToken: 'fcm_android_app_token_222222222',
      platform: 'android',
      deviceName: 'Pixel Android',
    });

    const deliveredTokens: string[] = [];
    const mockSuccessTransport = async ({ payload }: any) => {
      deliveredTokens.push(payload.message.token);
      return {
        ok: true,
        statusCode: 200,
        providerMessageId: `projects/parkxora/messages/${crypto.randomBytes(4).toString('hex')}`,
        isInvalidToken: false,
      };
    };

    const res = await notificationService.sendNotification({
      userId: f.customerId,
      recipientRole: 'customer',
      eventType: 'BOOKING_CONFIRMED',
      title: 'Booking Confirmed',
      message: 'Your bay is reserved.',
      idempotencyKey: `multi-dev-${f.customerId}`,
      pushTransport: mockSuccessTransport,
    });

    assert.equal(res.created, true);
    assert.equal(res.pushAttempted, 2);
    assert.equal(res.pushSucceeded, 2);
    assert.deepStrictEqual(deliveredTokens.sort(), [
      'fcm_android_app_token_222222222',
      'fcm_web_chrome_token_111111111',
    ]);

    // Duplicate send with same idempotencyKey must be ignored
    const dup = await notificationService.sendNotification({
      userId: f.customerId,
      recipientRole: 'customer',
      eventType: 'BOOKING_CONFIRMED',
      title: 'Booking Confirmed',
      message: 'Duplicate attempt',
      idempotencyKey: `multi-dev-${f.customerId}`,
      pushTransport: mockSuccessTransport,
    });
    assert.equal(dup.created, false);
    assert.equal(dup.pushAttempted, 0);
  });

  it('4. Automatically revokes UNREGISTERED / invalid FCM tokens and logs failed delivery with INVALID_FCM_TOKEN (never fake sent)', async () => {
    const f = setupNotificationFixture();
    const badToken = `fcm_expired_token_${crypto.randomBytes(6).toString('hex')}`;

    await notificationService.registerDeviceToken({
      userId: f.customerId,
      fcmToken: badToken,
      platform: 'web',
    });

    const res = await notificationService.sendNotification({
      userId: f.customerId,
      recipientRole: 'customer',
      eventType: 'BOOKING_CONFIRMED',
      title: 'Confirmed',
      message: 'Token invalid test',
      idempotencyKey: `bad-tok-${badToken}`,
      pushTransport: async () => ({
        ok: false,
        statusCode: 404,
        errorCode: 'UNREGISTERED',
        errorMessage: 'Requested entity was not found.',
        isInvalidToken: true,
      }),
    });

    assert.equal(res.pushFailed, 1);
    const activeDevices = await notificationService.getUserDevices(f.customerId, true);
    assert.equal(activeDevices.length, 0);

    const deliveries = f.store
      .getAllNotificationDeliveries()
      .filter((d) => d.user_id === f.customerId && d.channel === 'push');
    assert.equal(deliveries[0]?.status, 'failed');
    assert.equal(deliveries[0]?.error_code, 'INVALID_FCM_TOKEN');
    assert.equal(deliveries[0]?.sent_at, null);
  });

  it('5. Enforces strict Customer / Owner / Admin isolation on notifications and read actions', async () => {
    const f = setupNotificationFixture();

    const custNotif = await notificationService.sendNotification({
      userId: f.customerId,
      recipientRole: 'customer',
      eventType: 'BOOKING_CONFIRMED',
      title: 'Driver Only Alert',
      message: 'Secret pass link',
      idempotencyKey: `iso-c-${f.customerId}`,
      skipPush: true,
    });

    await notificationService.sendNotification({
      userId: f.ownerId,
      recipientRole: 'provider',
      eventType: 'NEW_BOOKING',
      title: 'Owner Only Alert',
      message: 'New bay booking',
      idempotencyKey: `iso-o-${f.ownerId}`,
      skipPush: true,
    });

    const custInbox = await notificationService.getUserNotifications(f.customerId);
    const ownerInbox = await notificationService.getUserNotifications(f.ownerId);

    assert.ok(custInbox.notifications.every((n) => n.user_id === f.customerId));
    assert.ok(ownerInbox.notifications.every((n) => n.user_id === f.ownerId));
    assert.equal(
      custInbox.notifications.some((n) => n.title === 'Owner Only Alert'),
      false
    );

    // Owner cannot mark Customer's notification read
    await notificationService.markAsRead(f.ownerId, custNotif.notification!.id);
    const afterUnauthorizedMark = await notificationService.getUserNotifications(f.customerId);
    assert.equal(afterUnauthorizedMark.unreadCount, 1);
  });

  it('6. Schedules -15m and 0m auto-checkout jobs on confirmation; invalidates & reschedules on extension; cancels on cancellation', async () => {
    const f = setupNotificationFixture();
    const now = Date.now();
    const bk = f.createConfirmedBooking(now + 30 * 60_000, now + 150 * 60_000);

    const jobs = await notificationService.scheduleCheckoutJobsForBooking(bk, 10);
    assert.equal(jobs.length, 2);
    assert.deepStrictEqual(
      jobs.map((j) => j.job_type).sort(),
      ['checkout_due', 'reminder_15m']
    );

    // Simulate extension -> invalidates old 2 jobs and creates 2 new jobs
    const extendedBooking: Booking = {
      ...bk,
      end_time: new Date(now + 210 * 60_000).toISOString(),
      extension_count: 1,
    };
    const nextJobs = await notificationService.scheduleCheckoutJobsForBooking(extendedBooking, 10);
    assert.equal(nextJobs.length, 2);

    const allBookingJobs = f.store.getNotificationJobsByBooking(bk.id);
    assert.equal(allBookingJobs.filter((j) => j.status === 'cancelled').length, 2);
    assert.equal(allBookingJobs.filter((j) => j.status === 'pending').length, 2);

    // Cancel booking -> cancels remaining pending jobs
    const cancelledCount = await notificationService.cancelPendingJobsForBooking(bk.id, 'Cancelled by user');
    assert.equal(cancelledCount, 2);
    assert.equal(
      f.store.getNotificationJobsByBooking(bk.id).filter((j) => j.status === 'pending').length,
      0
    );
  });

  it('7. Auto-completes checkout after end_time, notifies customer & owner, and retries failed push deliveries', async () => {
    const f = setupNotificationFixture();
    const now = Date.now();
    const endMs = now - 5 * 60_000;
    const bk = f.createConfirmedBooking(endMs - 120 * 60_000, endMs);
    // Simulate checked-in active session completing checkout cleanly at end_time
    bk.status = 'active';
    bk.checkout_status = 'CHECKED_IN';
    bk.occupancy_status = 'occupied';
    bk.check_in_at = new Date(endMs - 120 * 60_000).toISOString();
    f.store.createBooking(bk);

    await notificationService.registerDeviceToken({
      userId: f.ownerId,
      fcmToken: `fcm_owner_tok_${crypto.randomBytes(5).toString('hex')}`,
      platform: 'web',
    });

    let callNum = 0;
    const stats = await overstayRepo.runCheckoutAndOverstayReconciliation(now, async () => {
      callNum++;
      // Fail initially with transient 503
      return {
        ok: false,
        statusCode: 503,
        errorCode: 'UNAVAILABLE',
        errorMessage: 'Temporary FCM outage',
        isInvalidToken: false,
      };
    });

    assert.ok(callNum >= 1);
    assert.ok(stats.checkoutDueSent >= 1);

    const updated = f.store.getBookingById(bk.id);
    assert.equal(updated?.status, 'completed');
    assert.equal(updated?.checkout_status, 'CHECKOUT_COMPLETED');
    assert.equal(updated?.occupancy_status, 'vacant_confirmed');

    const ownerInbox = await notificationService.getUserNotifications(f.ownerId);
    assert.ok(
      ownerInbox.notifications.some((n) => n.notification_type === 'SPACE_VACANCY_CONFIRMED')
    );

    // Retry when FCM recovers
    const retryRes = await notificationService.retryFailedPushDeliveries(async () => ({
      ok: true,
      statusCode: 200,
      providerMessageId: 'projects/parkxora/messages/recovered-1',
      isInvalidToken: false,
    }));
    assert.ok(retryRes.succeeded >= 1);
  });

  it('8. Zero email / Resend / SMTP delivery code remains in notification or overstay modules', () => {
    const notifServiceSrc = fs.readFileSync('src/lib/notifications/notification-service.ts', 'utf8');
    const overstayRepoSrc = fs.readFileSync('src/lib/overstay/overstay-repository.ts', 'utf8');

    for (const forbidden of ['RESEND_API_KEY', 'api.resend.com', 'nodemailer', 'emailjs', 'emailTransport']) {
      assert.equal(notifServiceSrc.includes(forbidden), false, `Found forbidden ${forbidden} in notification-service`);
      assert.equal(overstayRepoSrc.includes(forbidden), false, `Found forbidden ${forbidden} in overstay-repository`);
    }
  });

  it('9. Persists notifications, devices, and scheduled jobs across simulated backend restart', async () => {
    const os = await import('os');
    const path = await import('path');
    const tmpStorePath = path.join(os.tmpdir(), `parkbnb-notif-restart-${crypto.randomBytes(4).toString('hex')}.json`);
    const prevStoreFile = process.env.PARKBNB_STORE_FILE;
    process.env.PARKBNB_STORE_FILE = tmpStorePath;

    try {
      const f = setupNotificationFixture();
      const bk = f.createConfirmedBooking(Date.now() + 60_000, Date.now() + 3600_000);
      await notificationService.registerDeviceToken({
        userId: f.customerId,
        fcmToken: 'fcm_restart_persistence_token_999999',
        platform: 'web',
      });
      await notificationService.scheduleCheckoutJobsForBooking(bk, 10);
      await notificationService.sendNotification({
        userId: f.customerId,
        recipientRole: 'customer',
        eventType: 'BOOKING_CONFIRMED',
        title: 'Persisted Notification',
        message: 'Survives restart',
        idempotencyKey: `restart-${bk.id}`,
        skipPush: true,
      });

      // Simulate backend process restart by clearing global singleton
      delete (globalThis as any).marketplaceStore;
      const reloadedStore = getLocalStore();

      assert.equal(reloadedStore.getNotificationDevicesForUser(f.customerId, true).length, 1);
      assert.equal(reloadedStore.getNotificationJobsByBooking(bk.id).length, 2);
      assert.ok(
        reloadedStore
          .getNotificationRecordsForUser(f.customerId)
          .some((n) => n.title === 'Persisted Notification')
      );
    } finally {
      delete (globalThis as any).marketplaceStore;
      if (prevStoreFile) process.env.PARKBNB_STORE_FILE = prevStoreFile;
      else delete process.env.PARKBNB_STORE_FILE;
      try { fs.unlinkSync(tmpStorePath); } catch {}
    }
  });

  it('10. Concurrent worker job claiming permits strictly 1 winner and enforces schedule versioning', async () => {
    const f = setupNotificationFixture();
    const now = Date.now();
    // Create booking ending in 5m so reminder_15m is already due
    const bk = f.createConfirmedBooking(now - 55 * 60_000, now + 5 * 60_000);
    bk.schedule_version = 2;

    const scheduled = await notificationService.scheduleCheckoutJobsForBooking(bk, 10);
    assert.equal(scheduled.length, 2);
    assert.ok(scheduled.every((j) => j.booking_schedule_version === 2));

    const [workerA, workerB] = await Promise.all([
      notificationService.claimDueNotificationJobs(10, now),
      notificationService.claimDueNotificationJobs(10, now),
    ]);

    const aIds = workerA.filter((j) => j.booking_id === bk.id).map((j) => j.id);
    const bIds = workerB.filter((j) => j.booking_id === bk.id).map((j) => j.id);
    // reminder_15m should be claimed strictly once across both concurrent workers
    assert.equal(aIds.length + bIds.length, 1);
  });

  it('11. Client-safe device listing redacts raw FCM tokens & SQL schema contains no email preferences', async () => {
    const f = setupNotificationFixture();
    const secretToken = 'fcm_super_secret_token_do_not_leak_987654';
    await notificationService.registerDeviceToken({
      userId: f.customerId,
      fcmToken: secretToken,
      platform: 'web',
      deviceName: 'Chrome MacBook',
    });

    const clientDevices = await notificationService.getUserDevicesForClient(f.customerId, false);
    assert.equal(clientDevices.length, 1);
    assert.equal(clientDevices[0].fcm_token, 'protected');
    assert.equal(clientDevices[0].device_name, 'Chrome MacBook');

    const sql = fs.readFileSync('supabase/migrations/20261202000002_firebase_fcm_notifications.sql', 'utf8');
    assert.ok(sql.includes('CREATE TABLE IF NOT EXISTS public.notifications'));
    assert.ok(sql.includes('CREATE TABLE IF NOT EXISTS public.notification_devices'));
    assert.ok(sql.includes('CREATE TABLE IF NOT EXISTS public.notification_preferences'));
    assert.ok(sql.includes('CREATE TABLE IF NOT EXISTS public.notification_jobs'));
    assert.ok(sql.includes('CREATE TABLE IF NOT EXISTS public.notification_deliveries'));
    assert.ok(sql.includes('FOR UPDATE SKIP LOCKED'));
    assert.ok(sql.includes('ALTER PUBLICATION supabase_realtime ADD TABLE public.notifications'));
    assert.ok(sql.includes('public.is_admin()'));
    const sqlNoComments = sql.replace(/--.*$/gm, '');
    assert.equal(/email_enabled|notify_email|smtp|nodemailer|resend/i.test(sqlNoComments), false);
  });

  it('12. Normalizes FIREBASE_PRIVATE_KEY across quoted, double-escaped, CRLF, and space-wrapped formats', async () => {
    const nodeCrypto = await import('node:crypto');
    const { resolveFcmServiceAccountCredentials } = await import('../src/lib/notifications/fcm-v1');
    const { privateKey } = nodeCrypto.generateKeyPairSync('rsa', {
      modulusLength: 2048,
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      publicKeyEncoding: { type: 'spki', format: 'pem' },
    });

    const prevProject = process.env.FIREBASE_PROJECT_ID;
    const prevEmail = process.env.FIREBASE_CLIENT_EMAIL;
    const prevKey = process.env.FIREBASE_PRIVATE_KEY;
    const prevJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;

    try {
      delete process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
      process.env.FIREBASE_PROJECT_ID = 'test-project';
      process.env.FIREBASE_CLIENT_EMAIL = 'firebase-adminsdk@test-project.iam.gserviceaccount.com';

      const bareBody = privateKey
        .replace(/-----BEGIN PRIVATE KEY-----/g, '')
        .replace(/-----END PRIVATE KEY-----/g, '')
        .trim();

      const variants = [
        privateKey,
        `"${privateKey.replace(/\n/g, '\\n')}"`,
        `'${privateKey.replace(/\n/g, '\\\\n')}'`,
        privateKey.replace(/\n/g, '\r\n'),
        privateKey.replace(/\n/g, ' '),
        bareBody,
      ];

      for (const variant of variants) {
        process.env.FIREBASE_PRIVATE_KEY = variant;
        const creds = resolveFcmServiceAccountCredentials();
        assert.ok(creds, 'Expected credentials to resolve');
        const keyObj = nodeCrypto.createPrivateKey({ key: creds.privateKey, format: 'pem' });
        assert.equal(keyObj.asymmetricKeyType, 'rsa');
      }
    } finally {
      if (prevProject === undefined) delete process.env.FIREBASE_PROJECT_ID;
      else process.env.FIREBASE_PROJECT_ID = prevProject;
      if (prevEmail === undefined) delete process.env.FIREBASE_CLIENT_EMAIL;
      else process.env.FIREBASE_CLIENT_EMAIL = prevEmail;
      if (prevKey === undefined) delete process.env.FIREBASE_PRIVATE_KEY;
      else process.env.FIREBASE_PRIVATE_KEY = prevKey;
      if (prevJson === undefined) delete process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
      else process.env.FIREBASE_SERVICE_ACCOUNT_JSON = prevJson;
    }
  });
});
